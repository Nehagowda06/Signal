import {
  AUTO_RESOLVE_KINDS, scrubText, TransientError,
  type CallFacts, type DeliveryFacts, type Finding,
} from '@signal/shared';
import type { Pool } from './pool';
import { clientOf, type WorkerTx } from './tx';

export { withWorkerTx, type WorkerTx } from './tx';

// Detection repo (worker_core, project ctx). SQL lives here only. Locks (all tx-scoped advisory, fixed order):
//   1 delivery lock → 2 event lock (trusted event only) → incidents (by id order) → alert jobs.
// Facts are committed by ingest BEFORE the detect job exists; later facts have their own later jobs. The event
// lock makes "record finding" and "evaluate auto-resolve" of two jobs on one event serialize, so the end
// state does not depend on which job runs first (I6).

const lockKey = (parts: string[]): string => `detect:${parts.join(':')}`;

export async function lockDelivery(tx: WorkerTx, environmentId: string, deliveryId: string): Promise<void> {
  await clientOf(tx).query('SELECT pg_advisory_xact_lock(hashtextextended($1, 5))', [lockKey(['d', environmentId, deliveryId])]);
}

export async function lockEvent(tx: WorkerTx, environmentId: string, provider: string, eventId: string): Promise<void> {
  await clientOf(tx).query('SELECT pg_advisory_xact_lock(hashtextextended($1, 5))', [lockKey(['e', environmentId, provider, eventId])]);
}

interface DeliveryRow {
  project_id: string;
  environment_id: string;
  delivery_id: string;
  provider: string;
  event_id: string | null;
  event_type: string | null;
  signature: 'valid' | 'invalid' | 'not_checked';
  outcome: 'failed' | 'processed' | 'skipped_duplicate' | null;
  duration_ms: number | null;
  error_class: string | null;
  error_code: string | null;
  error_message: string | null;
  reject_reason: string | null;
  steps: { name: string; ok: boolean; code?: string }[] | null;
  synthetic: boolean;
  env_mismatch: boolean;
  first_received_at: Date;
  sdk_instance: string | null;
}

/**
 * Facts for one delivery (null = purged / not in this project). Bounded: ≤50 calls. Facts are read AFTER the
 * caller took lockDelivery (and lockEvent when a trusted event id exists — see peekEventKey).
 */
export async function loadDeliveryFacts(tx: WorkerTx, environmentId: string, deliveryId: string): Promise<DeliveryFacts | null> {
  const c = clientOf(tx);
  const d = await c.query<DeliveryRow>(
    `SELECT project_id, environment_id, delivery_id, provider, event_id, event_type, signature, outcome, duration_ms, error_class,
            error_code, error_message, reject_reason, steps, synthetic, env_mismatch, first_received_at, sdk_instance
     FROM deliveries WHERE environment_id = $1 AND delivery_id = $2 AND project_id = $3`,
    [environmentId, deliveryId, tx.projectId],
  );
  const row = d.rows[0];
  if (!row) return null;
  const trusted = row.signature === 'valid' && row.event_id !== null;
  const failedStep = row.steps?.find((x) => !x.ok);
  // Name + ok only: nothing else of a step is needed for the rule evidence.
  const steps = row.steps?.map((x) => ({ name: x.name, ok: x.ok }));
  // Sequential: one pg client runs one query at a time.
  const calls = await c.query<{ seq: number; host: string; status: number | null; ms: number; timeout_set: boolean; outcome: string }>(
    'SELECT seq, host, status, ms, timeout_set, outcome FROM delivery_calls WHERE environment_id = $1 AND delivery_id = $2 ORDER BY seq',
    [environmentId, deliveryId],
  );
  const processed = trusted
    ? await c.query<{ n: string }>(
      `SELECT count(*) AS n FROM deliveries WHERE environment_id = $1 AND provider = $2 AND event_id = $3
         AND signature = 'valid' AND outcome = 'processed' AND NOT synthetic`,
      [environmentId, row.provider, row.event_id],
    )
    : null;
  // sdk_health: dropped telemetry for this SDK instance (or any instance of the env when unknown).
  const health = await c.query<{ n: string }>(
    `SELECT count(*) AS n FROM sdk_health WHERE environment_id = $1 AND dropped > 0 AND ($2::uuid IS NULL OR sdk_instance = $2::uuid)`,
    [environmentId, row.sdk_instance],
  );
  return {
    projectId: row.project_id, environmentId: row.environment_id, deliveryId: row.delivery_id, provider: row.provider,
    eventId: trusted ? row.event_id : null, eventType: row.event_type, signature: row.signature, outcome: row.outcome,
    durationMs: row.duration_ms, errorClass: row.error_class, errorCode: row.error_code, errorMessage: row.error_message,
    rejectReason: row.reject_reason, failedStep: failedStep ? { name: failedStep.name, code: failedStep.code ?? null } : null, steps: steps ?? null,
    synthetic: row.synthetic, envMismatch: row.env_mismatch, firstReceivedAt: row.first_received_at, sdkInstance: row.sdk_instance,
    calls: calls.rows.map((x): CallFacts => ({ seq: x.seq, host: x.host, status: x.status, ms: x.ms, timeoutSet: x.timeout_set, outcome: x.outcome })),
    eventProcessedDeliveries: processed ? Number(processed.rows[0]?.n ?? 0) : null,
    sdkDrops: Number(health.rows[0]?.n ?? 0) > 0,
  };
}

/** Trusted event key of a delivery (for lock ordering before facts are loaded). */
export async function peekEventKey(tx: WorkerTx, environmentId: string, deliveryId: string): Promise<{ provider: string; eventId: string } | null> {
  const r = await clientOf(tx).query<{ provider: string; event_id: string }>(
    `SELECT provider, event_id FROM deliveries WHERE environment_id = $1 AND delivery_id = $2 AND project_id = $3
       AND signature = 'valid' AND event_id IS NOT NULL`,
    [environmentId, deliveryId, tx.projectId],
  );
  const row = r.rows[0];
  return row ? { provider: row.provider, eventId: row.event_id } : null;
}

const SEVERITY_SQL = (col: string): string => `CASE ${col} WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END`;
const clip = (s: string): string => scrubText(s, 200);

/** Evidence is already structured; scrub every string again (I3) and cap the total. */
function cleanEvidence(e: Finding['evidence']): string {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(e).slice(0, 20)) out[clip(k)] = typeof v === 'string' ? clip(v) : v;
  return JSON.stringify(out);
}

export interface RecordResult {
  /** Findings that were new evidence (first link insert). */
  linked: number;
  /** Findings skipped: already linked (replay). */
  replayed: number;
  opened: number;
  /** ids of incidents touched (opened or counted) → evaluated for auto-resolve by the caller. */
  incidentIds: string[];
}

/**
 * Record findings. Idempotent + replay-safe + order-free:
 *  - link exists for (env, kind, linkKey) → skip (never recount, never reopen a resolved incident).
 *  - else upsert the ONE live incident of (env, kind, subject) [partial unique index], link ON CONFLICT DO NOTHING,
 *    count only when the link row was inserted.
 *  - new incident → `opened` alert job in SAME tx (outbox). previous_incident_id = latest resolved same subject.
 * Sorted by (kind, subject, linkKey) → consistent lock order.
 */
export async function recordFindings(tx: WorkerTx, environmentId: string, findings: readonly Finding[], now: Date): Promise<RecordResult> {
  const c = clientOf(tx);
  const res: RecordResult = { linked: 0, replayed: 0, opened: 0, incidentIds: [] };
  const sorted = [...findings].sort((a, b) => (a.kind + '\0' + a.subjectKey + '\0' + a.linkKey).localeCompare(b.kind + '\0' + b.subjectKey + '\0' + b.linkKey));
  for (const f of sorted) {
    const exists = await c.query('SELECT 1 FROM incident_links WHERE environment_id = $1 AND kind = $2 AND link_key = $3', [environmentId, f.kind, f.linkKey]);
    if (exists.rowCount === 1) {
      res.replayed++;
      continue;
    }
    const seen = f.seenAt.toISOString();
    const inc = await c.query<{ id: string; inserted: boolean }>(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, first_seen_at, last_seen_at, last_evidence, previous_incident_id, occurrence_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9::jsonb,
         (SELECT id FROM incidents WHERE environment_id = $2 AND kind = $3 AND subject_key = $4 AND status = 'resolved' ORDER BY resolved_at DESC, id LIMIT 1), 0)
       ON CONFLICT (environment_id, kind, subject_key) WHERE status IN ('open', 'acknowledged') DO UPDATE SET id = incidents.id
       RETURNING id, (xmax = 0) AS inserted`,
      [tx.projectId, environmentId, f.kind, f.subjectKey, f.severity, f.basis, f.confidence, seen, cleanEvidence(f.evidence)],
    );
    const incident = inc.rows[0];
    if (!incident) throw new TransientError('internal_error', { message: 'incident upsert returned no row' });
    const link = await c.query(
      `INSERT INTO incident_links (incident_id, project_id, environment_id, kind, link_key, provider, event_id, delivery_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (environment_id, kind, link_key) DO NOTHING`,
      [incident.id, tx.projectId, environmentId, f.kind, f.linkKey, f.provider, f.eventId, f.deliveryId],
    );
    if (link.rowCount !== 1) {
      // Same evidence linked concurrently by another tx. Joined an existing live incident → just a replay.
      // We created a NEW incident (the other one was resolved meanwhile) → it would be an empty phantom: roll back,
      // the job retries and sees the link. (Detect jobs hold delivery/event locks, so this is a backstop.)
      if (incident.inserted) throw new TransientError('internal_error', { message: 'incident link race' });
      res.replayed++;
      continue;
    }
    // Counters move only here (first link insert). Latest evidence = greatest SERVER receive time (order-free).
    await c.query(
      `UPDATE incidents SET occurrence_count = occurrence_count + 1,
         first_seen_at = LEAST(first_seen_at, $2::timestamptz),
         severity = CASE WHEN ${SEVERITY_SQL('$3')} > ${SEVERITY_SQL('severity')} THEN $3 ELSE severity END,
         last_evidence = CASE WHEN $2::timestamptz >= last_seen_at THEN $4::jsonb ELSE last_evidence END,
         last_seen_at = GREATEST(last_seen_at, $2::timestamptz)
       WHERE id = $1`,
      [incident.id, seen, f.severity, cleanEvidence(f.evidence)],
    );
    res.linked++;
    res.incidentIds.push(incident.id);
    if (incident.inserted) {
      res.opened++;
      await enqueueAlert(tx, incident.id, 'opened', now);
    }
  }
  return res;
}

export type AlertTransition = 'opened' | 'resolved';

/** Alert job in the SAME tx as the transition (I7 outbox). dedupe: one pending per (incident, transition). */
export async function enqueueAlert(tx: WorkerTx, incidentId: string, transition: AlertTransition, now: Date): Promise<void> {
  await clientOf(tx).query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'alert', jsonb_build_object('incident_id', $2::text, 'transition', $3::text), 'incident:' || $2::text || ':' || $3::text, $4, $4)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [tx.projectId, incidentId, transition, now.toISOString()],
  );
}

/**
 * Auto-resolve (kinds failed, incomplete ONLY — see docs/detectors.md). Live incidents linked to this trusted
 * event or this delivery resolve when EVERY link is satisfied:
 *  - link has trusted event → ≥1 distinct non-synthetic valid delivery of it with outcome=processed;
 *  - kind incomplete → or the delivery has finished (outcome set).
 * One conditional UPDATE: only the winner of a race (auto vs manual) enqueues the recovery alert.
 */
export async function autoResolve(
  tx: WorkerTx,
  environmentId: string,
  scope: { provider: string; eventId: string | null; deliveryId: string; extraIncidentIds?: readonly string[] },
  now: Date,
): Promise<string[]> {
  const c = clientOf(tx);
  const r = await c.query<{ id: string }>(
    `WITH cand AS (
       SELECT i.id FROM incidents i
       WHERE i.environment_id = $1 AND i.status IN ('open', 'acknowledged') AND i.kind = ANY($2::text[])
         AND (i.id = ANY($6::uuid[]) OR i.id IN (
           SELECT l.incident_id FROM incident_links l WHERE l.environment_id = $1
             AND (l.delivery_id = $5::uuid OR ($4::text IS NOT NULL AND l.provider = $3 AND l.event_id = $4))))
       ORDER BY i.id FOR UPDATE)
     UPDATE incidents i SET status = 'resolved', resolved_at = $7, resolved_by = 'auto'
     FROM cand
     WHERE i.id = cand.id AND NOT EXISTS (
       SELECT 1 FROM incident_links l WHERE l.incident_id = i.id AND NOT (
         (l.event_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM deliveries d WHERE d.environment_id = l.environment_id AND d.provider = l.provider AND d.event_id = l.event_id
              AND d.signature = 'valid' AND d.outcome = 'processed' AND NOT d.synthetic))
         OR (i.kind = 'incomplete' AND EXISTS (
            SELECT 1 FROM deliveries d WHERE d.environment_id = l.environment_id AND d.delivery_id = l.delivery_id AND d.outcome IS NOT NULL))))
     RETURNING i.id`,
    [environmentId, [...AUTO_RESOLVE_KINDS], scope.provider, scope.eventId, scope.deliveryId,
      scope.extraIncidentIds ? [...scope.extraIncidentIds] : [], now.toISOString()],
  );
  const ids = r.rows.map((x) => x.id).sort();
  for (const id of ids) await enqueueAlert(tx, id, 'resolved', now);
  return ids;
}

export interface SweepCandidate {
  /** deliveries.id: keyset tiebreak. */
  rowId: string;
  projectId: string;
  environmentId: string;
  deliveryId: string;
  firstReceivedAt: Date;
}

/**
 * Sweeper scan (cross-project read, no tenant ctx): unfinished deliveries of ONE provider group older than the cutoff,
 * not yet linked to an `incomplete` incident. Keyset on (first_received_at, id), bounded. Query: deliveries_unfinished.
 * `provider` = exact id, or `custom:%` pattern when `like` is true.
 */
export async function findIncompleteCandidates(
  pool: Pool,
  o: { provider: string; like: boolean; olderThan: Date; newerThan: Date; limit: number; after?: { at: Date; id: string } },
): Promise<SweepCandidate[]> {
  const r = await pool.query<{ project_id: string; environment_id: string; delivery_id: string; first_received_at: Date; id: string }>(
    `SELECT d.project_id, d.environment_id, d.delivery_id, d.first_received_at, d.id FROM deliveries d
     WHERE d.outcome IS NULL AND d.signature <> 'invalid' AND NOT d.synthetic
       AND (CASE WHEN $2::boolean THEN d.provider LIKE $1 ELSE d.provider = $1 END)
       AND d.first_received_at < $3 AND d.first_received_at >= $4
       AND ($6::timestamptz IS NULL OR (d.first_received_at, d.id) > ($6::timestamptz, $7::uuid))
       AND NOT EXISTS (SELECT 1 FROM incident_links l WHERE l.environment_id = d.environment_id AND l.kind = 'incomplete'
                         AND l.link_key = 'd:' || d.delivery_id::text)
     ORDER BY d.first_received_at, d.id LIMIT $5`,
    [o.provider, o.like, o.olderThan.toISOString(), o.newerThan.toISOString(), o.limit, o.after?.at.toISOString() ?? null, o.after?.id ?? '00000000-0000-0000-0000-000000000000'],
  );
  return r.rows.map((x) => ({ rowId: x.id, projectId: x.project_id, environmentId: x.environment_id, deliveryId: x.delivery_id, firstReceivedAt: x.first_received_at }));
}
