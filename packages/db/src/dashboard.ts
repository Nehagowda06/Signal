import { PermanentError, type Basis, type CheckClass, type Confidence, type EnvKind, type IncidentKind, type MonitorState, type Severity } from '@signal/shared';
import type { PoolClient } from 'pg';
import type { IncidentRecord, IncidentStatus } from './incidents';
import { clientOf, type UserTx } from './tx';
import { appendAudit } from './users';

// Dashboard reads (P1.9): everything the UI lists or detail-views, plus incident acknowledge/resolve scoped to a project.
// SQL lives here only. Every function takes a UserTx (RLS: owner only) AND the project id the route already authorized, and
// re-checks that the child row belongs to THAT project (a user who owns two projects must not read B through A's URL).
// Not found / not owned → not_found (404, never 403). Lists are keyset-paged (microsecond cursor), max page enforced by caller.

/** Opaque position in a (timestamp DESC, id DESC) list. `at` is the DB's own text (microseconds): a JS Date would round. */
export interface PageCursor {
  at: string;
  id: string;
}
export interface Paged<T> {
  items: T[];
  next: PageCursor | null;
}

/** UTC text with microseconds, round-trips through timestamptz without loss. */
export const stamp = (col: string): string => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** One keyset window: rows after the cursor, at most `limit`. */
export interface PageWindow {
  after?: PageCursor | undefined;
  limit: number;
}

/** limit+1 rows fetched → next cursor only when a further row exists. */
export function page<R extends { cur_at: string; cur_id: string }, T>(rows: R[], limit: number, map: (r: R) => T): Paged<T> {
  const more = rows.length > limit;
  const kept = more ? rows.slice(0, limit) : rows;
  const last = kept[kept.length - 1];
  return { items: kept.map(map), next: more && last ? { at: last.cur_at, id: last.cur_id } : null };
}

async function environmentId(c: PoolClient, projectId: string, env: EnvKind): Promise<string> {
  const r = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [projectId, env]);
  const id = r.rows[0]?.id;
  if (id === undefined) throw new PermanentError('not_found');
  return id;
}

// ---- incidents -----------------------------------------------------------------------------------------------------

export type IncidentStatusFilter = IncidentStatus | 'active';

export interface IncidentView extends IncidentRecord {
  env: EnvKind;
}

interface IncidentRow {
  id: string; project_id: string; environment_id: string; env: EnvKind; kind: IncidentKind; subject_key: string; severity: Severity; basis: Basis;
  confidence: Confidence; status: IncidentStatus; occurrence_count: number; first_seen_at: Date; last_seen_at: Date;
  last_evidence: Record<string, unknown> | null; acknowledged_at: Date | null; resolved_at: Date | null; resolved_by: 'auto' | 'user' | null;
  previous_incident_id: string | null; cur_at: string; cur_id: string;
}

const INCIDENT_COLS = `i.id, i.project_id, i.environment_id, e.kind AS env, i.kind, i.subject_key, i.severity, i.basis, i.confidence, i.status,
  i.occurrence_count, i.first_seen_at, i.last_seen_at, i.last_evidence, i.acknowledged_at, i.resolved_at, i.resolved_by, i.previous_incident_id,
  ${stamp('i.last_seen_at')} AS cur_at, i.id::text AS cur_id`;
const INCIDENT_FROM = 'FROM incidents i JOIN environments e ON e.id = i.environment_id AND e.project_id = i.project_id';

const toIncident = (r: IncidentRow): IncidentView => ({
  id: r.id, projectId: r.project_id, environmentId: r.environment_id, env: r.env, kind: r.kind, subjectKey: r.subject_key, severity: r.severity,
  basis: r.basis, confidence: r.confidence, status: r.status, occurrenceCount: r.occurrence_count, firstSeenAt: r.first_seen_at,
  lastSeenAt: r.last_seen_at, lastEvidence: r.last_evidence, acknowledgedAt: r.acknowledged_at, resolvedAt: r.resolved_at, resolvedBy: r.resolved_by,
  previousIncidentId: r.previous_incident_id,
});

export interface ListIncidentsInput {
  projectId: string;
  env: EnvKind;
  status?: IncidentStatusFilter | undefined;
  kind?: IncidentKind | undefined;
  after?: PageCursor | undefined;
  limit: number;
}

/** Newest activity first. Query uses incidents_env_recent (environment_id, last_seen_at DESC, id). */
export async function listIncidents(tx: UserTx, i: ListIncidentsInput): Promise<Paged<IncidentView>> {
  const c = clientOf(tx);
  const envId = await environmentId(c, i.projectId, i.env);
  const statuses = i.status === undefined ? null : i.status === 'active' ? ['open', 'acknowledged'] : [i.status];
  const r = await c.query<IncidentRow>(
    `SELECT ${INCIDENT_COLS} ${INCIDENT_FROM}
     WHERE i.environment_id = $1 AND i.project_id = $2
       AND ($3::text[] IS NULL OR i.status = ANY($3))
       AND ($4::text IS NULL OR i.kind = $4)
       AND ($5::timestamptz IS NULL OR (i.last_seen_at, i.id) < ($5::timestamptz, $6::uuid))
     ORDER BY i.last_seen_at DESC, i.id DESC LIMIT $7`,
    [envId, i.projectId, statuses, i.kind ?? null, i.after?.at ?? null, i.after?.id ?? null, i.limit + 1],
  );
  return page(r.rows, i.limit, toIncident);
}

/** Own incident of THIS project. `lock` = FOR UPDATE (state change below must see a stable status). */
export async function getProjectIncident(tx: UserTx, projectId: string, id: string, lock = false): Promise<IncidentView> {
  const r = await clientOf(tx).query<IncidentRow>(
    `SELECT ${INCIDENT_COLS} ${INCIDENT_FROM} WHERE i.id = $1 AND i.project_id = $2 ${lock ? 'FOR UPDATE OF i' : ''}`,
    [id, projectId],
  );
  const row = r.rows[0];
  if (!row) throw new PermanentError('not_found');
  return toIncident(row);
}

export interface IncidentLink {
  provider: string;
  /** Trusted event identity only (signature valid at detection). */
  eventId: string | null;
  deliveryId: string | null;
  createdAt: Date;
}

/** Evidence units of an incident, newest first, bounded. */
export async function listIncidentLinks(tx: UserTx, projectId: string, incidentId: string, limit: number): Promise<IncidentLink[]> {
  const r = await clientOf(tx).query<{ provider: string; event_id: string | null; delivery_id: string | null; created_at: Date }>(
    `SELECT provider, event_id, delivery_id, created_at FROM incident_links
     WHERE incident_id = $1 AND project_id = $2 ORDER BY created_at DESC, link_key LIMIT $3`,
    [incidentId, projectId, limit],
  );
  return r.rows.map((l) => ({ provider: l.provider, eventId: l.event_id, deliveryId: l.delivery_id, createdAt: l.created_at }));
}

/**
 * open → acknowledged. Row locked first, so the audit row is written exactly when the status really changed.
 * Already acknowledged/resolved → unchanged record, no audit (idempotent).
 */
export async function acknowledgeProjectIncident(tx: UserTx, projectId: string, id: string, now: Date, requestId?: string): Promise<IncidentView> {
  const before = await getProjectIncident(tx, projectId, id, true);
  if (before.status !== 'open') return before;
  await clientOf(tx).query(`UPDATE incidents SET status = 'acknowledged', acknowledged_at = $2 WHERE id = $1 AND project_id = $3`, [id, now.toISOString(), projectId]);
  await appendAudit(tx, { action: 'incident.acknowledge', requestId, projectId, targetId: id });
  return getProjectIncident(tx, projectId, id);
}

/**
 * open|acknowledged → resolved by user + ONE recovery alert job in the same tx. Row locked: a concurrent auto-resolve or a
 * second click waits, then sees `resolved` and changes nothing (1 recovery per incident, I10).
 */
export async function resolveProjectIncident(tx: UserTx, projectId: string, id: string, now: Date, requestId?: string): Promise<IncidentView> {
  const before = await getProjectIncident(tx, projectId, id, true);
  if (before.status === 'resolved') return before;
  const c = clientOf(tx);
  await c.query(`UPDATE incidents SET status = 'resolved', resolved_at = $2, resolved_by = 'user' WHERE id = $1 AND project_id = $3`, [id, now.toISOString(), projectId]);
  await c.query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'alert', jsonb_build_object('incident_id', $2::text, 'transition', 'resolved'), 'incident:' || $2::text || ':resolved', $3, $3)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [projectId, id, now.toISOString()],
  );
  await appendAudit(tx, { action: 'incident.resolve', requestId, projectId, targetId: id });
  return getProjectIncident(tx, projectId, id);
}

// ---- deliveries (handler runs) -------------------------------------------------------------------------------------

export const DELIVERY_OUTCOME_FILTERS = ['failed', 'processed', 'skipped_duplicate', 'in_progress'] as const;
export type DeliveryOutcomeFilter = (typeof DELIVERY_OUTCOME_FILTERS)[number];
export type SignatureState = 'valid' | 'invalid' | 'not_checked';

export interface DeliverySummary {
  deliveryId: string;
  provider: string;
  /** Provider event id as REPORTED. Trusted only when signature = 'valid' (I5). */
  eventId: string | null;
  eventType: string | null;
  signature: SignatureState;
  outcome: 'failed' | 'processed' | 'skipped_duplicate' | null;
  httpStatusReturned: number | null;
  durationMs: number | null;
  errorCode: string | null;
  errorClass: string | null;
  synthetic: boolean;
  conflict: boolean;
  envMismatch: boolean;
  clockSuspect: boolean;
  receivedAt: Date;
  lastReceivedAt: Date;
}

interface DeliveryRow {
  delivery_id: string; provider: string; event_id: string | null; event_type: string | null; signature: SignatureState;
  outcome: DeliverySummary['outcome']; http_status_returned: number | null; duration_ms: number | null; error_code: string | null;
  error_class: string | null; synthetic: boolean; conflict: boolean; env_mismatch: boolean; clock_suspect: boolean;
  first_received_at: Date; last_received_at: Date; cur_at: string; cur_id: string;
}

const DELIVERY_COLS = `d.delivery_id, d.provider, d.event_id, d.event_type, d.signature, d.outcome, d.http_status_returned, d.duration_ms, d.error_code,
  d.error_class, d.synthetic, d.conflict, d.env_mismatch, d.clock_suspect, d.first_received_at, d.last_received_at,
  ${stamp('d.first_received_at')} AS cur_at, d.id::text AS cur_id`;

const toDelivery = (r: DeliveryRow): DeliverySummary => ({
  deliveryId: r.delivery_id, provider: r.provider, eventId: r.event_id, eventType: r.event_type, signature: r.signature, outcome: r.outcome,
  httpStatusReturned: r.http_status_returned, durationMs: r.duration_ms, errorCode: r.error_code, errorClass: r.error_class, synthetic: r.synthetic,
  conflict: r.conflict, envMismatch: r.env_mismatch, clockSuspect: r.clock_suspect, receivedAt: r.first_received_at, lastReceivedAt: r.last_received_at,
});

export interface ListDeliveriesInput {
  projectId: string;
  env: EnvKind;
  provider?: string | undefined;
  eventType?: string | undefined;
  outcome?: DeliveryOutcomeFilter | undefined;
  signature?: SignatureState | undefined;
  synthetic?: boolean | undefined;
  conflict?: boolean | undefined;
  envMismatch?: boolean | undefined;
  after?: PageCursor | undefined;
  limit: number;
}

/**
 * Newest first by SERVER receive time (I13), id as tiebreak. Query uses deliveries_recent (environment_id, first_received_at DESC);
 * filters narrow rows on that scan (bounded by the per-day quota × retention). New rows sort ahead of any cursor, so
 * paging is stable under inserts.
 */
export async function listDeliveries(tx: UserTx, i: ListDeliveriesInput): Promise<Paged<DeliverySummary>> {
  const c = clientOf(tx);
  const envId = await environmentId(c, i.projectId, i.env);
  const r = await c.query<DeliveryRow>(
    `SELECT ${DELIVERY_COLS} FROM deliveries d
     WHERE d.environment_id = $1 AND d.project_id = $2
       AND ($3::text IS NULL OR d.provider = $3)
       AND ($4::text IS NULL OR d.event_type = $4)
       AND ($5::text IS NULL OR CASE $5 WHEN 'in_progress' THEN d.outcome IS NULL AND d.signature <> 'invalid' ELSE d.outcome = $5 END)
       AND ($6::text IS NULL OR d.signature = $6)
       AND ($7::boolean IS NULL OR d.synthetic = $7)
       AND ($8::boolean IS NULL OR d.conflict = $8)
       AND ($9::boolean IS NULL OR d.env_mismatch = $9)
       AND ($10::timestamptz IS NULL OR (d.first_received_at, d.id) < ($10::timestamptz, $11::uuid))
     ORDER BY d.first_received_at DESC, d.id DESC LIMIT $12`,
    [envId, i.projectId, i.provider ?? null, i.eventType ?? null, i.outcome ?? null, i.signature ?? null, i.synthetic ?? null, i.conflict ?? null,
      i.envMismatch ?? null, i.after?.at ?? null, i.after?.id ?? null, i.limit + 1],
  );
  return page(r.rows, i.limit, toDelivery);
}

export interface DeliveryCall {
  seq: number;
  method: string;
  host: string;
  status: number | null;
  ms: number;
  timeoutSet: boolean;
  outcome: string;
  contentClass: string | null;
  size: number | null;
  label: string | null;
  conflict: boolean;
}

export interface DeliveryDetail extends DeliverySummary {
  rejectReason: string | null;
  errorMessage: string | null;
  steps: unknown;
  startedAt: Date | null;
  sdkVersion: string | null;
  sdkRuntime: string | null;
  release: string | null;
  deployEnv: string | null;
  livemode: boolean | null;
  objectType: string | null;
  objectId: string | null;
  calls: DeliveryCall[];
  /** Other deliveries of the SAME trusted event (provider redelivery / retries). Empty unless this delivery's signature is valid. */
  related: DeliverySummary[];
  /** Incidents this delivery is evidence of. */
  incidents: { id: string; kind: IncidentKind; status: IncidentStatus; severity: Severity }[];
}

const RELATED_MAX = 20;

/** Own delivery in THIS project + environment, by the SDK delivery id (unique per environment). */
export async function getDelivery(tx: UserTx, projectId: string, env: EnvKind, deliveryId: string): Promise<DeliveryDetail> {
  const c = clientOf(tx);
  const envId = await environmentId(c, projectId, env);
  const d = await c.query<DeliveryRow & {
    reject_reason: string | null; error_message: string | null; steps: unknown; started_at: Date | null; sdk_version: string | null;
    sdk_runtime: string | null; release: string | null; deploy_env: string | null; livemode: boolean | null; object_type: string | null; object_id: string | null;
  }>(
    `SELECT ${DELIVERY_COLS}, d.reject_reason, d.error_message, d.steps, d.started_at, d.sdk_version, d.sdk_runtime, d.release, d.deploy_env,
            d.livemode, d.object_type, d.object_id
     FROM deliveries d WHERE d.environment_id = $1 AND d.project_id = $2 AND d.delivery_id = $3`,
    [envId, projectId, deliveryId],
  );
  const row = d.rows[0];
  if (!row) throw new PermanentError('not_found');

  const calls = await c.query<{
    seq: number; method: string; host: string; status: number | null; ms: number; timeout_set: boolean; outcome: string;
    content_class: string | null; size: number | null; label: string | null; conflict: boolean;
  }>(
    `SELECT seq, method, host, status, ms, timeout_set, outcome, content_class, size, label, conflict
     FROM delivery_calls WHERE environment_id = $1 AND delivery_id = $2 ORDER BY seq`,
    [envId, deliveryId],
  );

  // Correlate by event identity only when THIS delivery proved it (valid signature) and only with other valid ones (I5).
  const related =
    row.signature === 'valid' && row.event_id !== null
      ? await c.query<DeliveryRow>(
          `SELECT ${DELIVERY_COLS} FROM deliveries d
           WHERE d.environment_id = $1 AND d.provider = $2 AND d.event_id = $3 AND d.signature = 'valid' AND d.delivery_id <> $4
           ORDER BY d.first_received_at DESC, d.id DESC LIMIT $5`,
          [envId, row.provider, row.event_id, deliveryId, RELATED_MAX],
        )
      : { rows: [] as DeliveryRow[] };

  const inc = await c.query<{ id: string; kind: IncidentKind; status: IncidentStatus; severity: Severity }>(
    `SELECT i.id, i.kind, i.status, i.severity FROM incident_links l JOIN incidents i ON i.id = l.incident_id AND i.environment_id = l.environment_id
     WHERE l.environment_id = $1 AND l.delivery_id = $2 ORDER BY i.last_seen_at DESC, i.id DESC LIMIT 20`,
    [envId, deliveryId],
  );

  return {
    ...toDelivery(row),
    rejectReason: row.reject_reason, errorMessage: row.error_message, steps: row.steps, startedAt: row.started_at, sdkVersion: row.sdk_version,
    sdkRuntime: row.sdk_runtime, release: row.release, deployEnv: row.deploy_env, livemode: row.livemode, objectType: row.object_type, objectId: row.object_id,
    calls: calls.rows.map((k) => ({
      seq: k.seq, method: k.method, host: k.host, status: k.status, ms: k.ms, timeoutSet: k.timeout_set, outcome: k.outcome,
      contentClass: k.content_class, size: k.size, label: k.label, conflict: k.conflict,
    })),
    related: related.rows.map(toDelivery),
    incidents: inc.rows,
  };
}

// ---- overview + setup ----------------------------------------------------------------------------------------------

export interface DeliveryCounts {
  total: number;
  processed: number;
  failed: number;
  duplicate: number;
  inProgress: number;
  rejected: number;
}

export interface Overview {
  /** Real traffic only: synthetic (test events) excluded. */
  last24h: DeliveryCounts;
  last7d: DeliveryCounts;
  openIncidents: { total: number; bySeverity: Record<Severity, number> };
  monitors: { byState: Partial<Record<MonitorState, number>>; down: { id: string; name: string; lastCheckedAt: Date | null; lastErrorCode: string | null }[] };
  /** Cumulative per SDK process (merged by GREATEST), over instances that reported in the last 24h. */
  sdk: { instances: number; dropped: number; retried: number; lastReportAt: Date | null };
  /** Project-wide, today (UTC). */
  usageToday: { deliveries: number; strippedFields: number; rejectedRecords: number; quotaHits: number; eventTypeOverflow: number };
}

const DOWN_LIST_MAX = 10;

async function counts(c: PoolClient, envId: string, since: Date): Promise<DeliveryCounts> {
  const r = await c.query<Record<keyof DeliveryCounts, number>>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE outcome = 'processed')::int AS processed,
            count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
            count(*) FILTER (WHERE outcome = 'skipped_duplicate')::int AS duplicate,
            count(*) FILTER (WHERE outcome IS NULL AND signature <> 'invalid')::int AS "inProgress",
            count(*) FILTER (WHERE signature = 'invalid')::int AS rejected
     FROM deliveries WHERE environment_id = $1 AND NOT synthetic AND first_received_at >= $2`,
    [envId, since.toISOString()],
  );
  const row = r.rows[0];
  if (!row) throw new Error('count query returned no row');
  return row;
}

/** Dashboard home for one environment. Windows are relative to the SERVER `now` the caller passes (fake-clock friendly). */
export async function getOverview(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date }): Promise<Overview> {
  const c = clientOf(tx);
  const envId = await environmentId(c, i.projectId, i.env);
  const h24 = new Date(i.now.getTime() - 24 * 3_600_000);
  const d7 = new Date(i.now.getTime() - 7 * 24 * 3_600_000);
  const [last24h, last7d] = [await counts(c, envId, h24), await counts(c, envId, d7)];

  const inc = await c.query<{ severity: Severity; n: number }>(
    `SELECT severity, count(*)::int AS n FROM incidents WHERE environment_id = $1 AND status IN ('open', 'acknowledged') GROUP BY severity`,
    [envId],
  );
  const bySeverity: Record<Severity, number> = { low: 0, medium: 0, high: 0 };
  for (const r of inc.rows) bySeverity[r.severity] = r.n;

  // Paused monitors keep their last state but are not being checked: they count as neither up nor down.
  const states = await c.query<{ state: MonitorState; n: number }>(`SELECT state, count(*)::int AS n FROM monitors WHERE environment_id = $1 AND kind <> 'endpoint_probe' AND enabled GROUP BY state`, [envId]);
  const down = await c.query<{ id: string; name: string; last_checked_at: Date | null; last_error_code: string | null }>(
    `SELECT id, name, last_checked_at, last_error_code FROM monitors WHERE environment_id = $1 AND kind <> 'endpoint_probe' AND enabled AND state = 'down' ORDER BY last_checked_at DESC NULLS LAST, id LIMIT $2`,
    [envId, DOWN_LIST_MAX],
  );
  const byState: Partial<Record<MonitorState, number>> = {};
  for (const r of states.rows) byState[r.state] = r.n;

  const sdk = await c.query<{ instances: number; dropped: string; retried: string; last: Date | null }>(
    `SELECT count(*)::int AS instances, coalesce(sum(dropped), 0)::text AS dropped, coalesce(sum(retried), 0)::text AS retried, max(updated_at) AS last
     FROM sdk_health WHERE environment_id = $1 AND updated_at >= $2`,
    [envId, h24.toISOString()],
  );
  const s = sdk.rows[0];

  const day = i.now.toISOString().slice(0, 10);
  const u = await c.query<{ deliveries: number; stripped_fields: number; rejected_records: number; quota_hits: number; event_type_overflow: number }>(
    'SELECT deliveries, stripped_fields, rejected_records, quota_hits, event_type_overflow FROM daily_usage WHERE project_id = $1 AND day = $2::date',
    [i.projectId, day],
  );
  const usage = u.rows[0];

  return {
    last24h, last7d,
    openIncidents: { total: bySeverity.low + bySeverity.medium + bySeverity.high, bySeverity },
    monitors: { byState, down: down.rows.map((m) => ({ id: m.id, name: m.name, lastCheckedAt: m.last_checked_at, lastErrorCode: m.last_error_code })) },
    sdk: { instances: s?.instances ?? 0, dropped: Number(s?.dropped ?? 0), retried: Number(s?.retried ?? 0), lastReportAt: s?.last ?? null },
    usageToday: {
      deliveries: usage?.deliveries ?? 0, strippedFields: usage?.stripped_fields ?? 0, rejectedRecords: usage?.rejected_records ?? 0,
      quotaHits: usage?.quota_hits ?? 0, eventTypeOverflow: usage?.event_type_overflow ?? 0,
    },
  };
}

export interface SetupStatus {
  activeKeys: number;
  /** Any authenticated key call (ping or ingest), throttled to ≤1 write/min per key. */
  keyLastUsedAt: Date | null;
  /** Last time the SDK `ping` reached us with a key of this environment. */
  pingSeenAt: Date | null;
  /** First test event (`synthetic`). */
  firstTestEventAt: Date | null;
  /** First/last REAL delivery (synthetic excluded). */
  firstEventAt: Date | null;
  lastEventAt: Date | null;
  sdk: { instances: number; lastReportAt: Date | null; version: string | null; runtime: string | null };
}

/** Setup-wizard progress for one environment: bounded scalar reads, safe to poll. */
export async function getSetupStatus(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<SetupStatus> {
  const c = clientOf(tx);
  const envId = await environmentId(c, i.projectId, i.env);
  const r = await c.query<{
    active_keys: number; key_last_used_at: Date | null; ping_seen_at: Date | null; first_test: Date | null; first_event: Date | null; last_event: Date | null;
    instances: number; sdk_last: Date | null; sdk_version: string | null; sdk_runtime: string | null;
  }>(
    `SELECT
       (SELECT count(*)::int FROM api_keys WHERE environment_id = $1 AND revoked_at IS NULL) AS active_keys,
       (SELECT max(last_used_at) FROM api_keys WHERE environment_id = $1 AND revoked_at IS NULL) AS key_last_used_at,
       (SELECT last_ping_at FROM env_pings WHERE environment_id = $1) AS ping_seen_at,
       (SELECT min(first_received_at) FROM deliveries WHERE environment_id = $1 AND synthetic) AS first_test,
       (SELECT min(first_received_at) FROM deliveries WHERE environment_id = $1 AND NOT synthetic) AS first_event,
       (SELECT max(first_received_at) FROM deliveries WHERE environment_id = $1 AND NOT synthetic) AS last_event,
       (SELECT count(*)::int FROM sdk_health WHERE environment_id = $1) AS instances,
       (SELECT max(updated_at) FROM sdk_health WHERE environment_id = $1) AS sdk_last,
       (SELECT sdk_version FROM deliveries WHERE environment_id = $1 AND sdk_version IS NOT NULL ORDER BY first_received_at DESC LIMIT 1) AS sdk_version,
       (SELECT sdk_runtime FROM deliveries WHERE environment_id = $1 AND sdk_runtime IS NOT NULL ORDER BY first_received_at DESC LIMIT 1) AS sdk_runtime`,
    [envId],
  );
  const row = r.rows[0];
  if (!row) throw new Error('setup query returned no row');
  return {
    activeKeys: row.active_keys, keyLastUsedAt: row.key_last_used_at, pingSeenAt: row.ping_seen_at, firstTestEventAt: row.first_test, firstEventAt: row.first_event, lastEventAt: row.last_event,
    sdk: { instances: row.instances, lastReportAt: row.sdk_last, version: row.sdk_version, runtime: row.sdk_runtime },
  };
}

// ---- monitor history -----------------------------------------------------------------------------------------------

export interface MonitorCheckView {
  id: string;
  checkedAt: Date;
  class: CheckClass;
  status: number | null;
  ms: number | null;
  errorCode: string | null;
  bytes: number | null;
  /** [{i, ok, actual?}] — `actual` is UNTRUSTED text from the monitored URL. */
  assertions: unknown;
  transition: 'up' | 'down' | null;
}

/** History of one monitor of THIS project, newest first. Query uses monitor_checks_history (monitor_id, checked_at DESC, id). */
export async function listMonitorChecks(
  tx: UserTx, i: { projectId: string; monitorId: string; after?: PageCursor | undefined; limit: number },
): Promise<Paged<MonitorCheckView>> {
  const c = clientOf(tx);
  const own = await c.query('SELECT 1 FROM monitors WHERE id = $1 AND project_id = $2', [i.monitorId, i.projectId]);
  if (own.rows.length === 0) throw new PermanentError('not_found');
  const r = await c.query<{
    id: string; checked_at: Date; class: CheckClass; status: number | null; ms: number | null; error_code: string | null; bytes: number | null;
    assertions: unknown; transition: 'up' | 'down' | null; cur_at: string; cur_id: string;
  }>(
    `SELECT id, checked_at, class, status, ms, error_code, bytes, assertions, transition, ${stamp('checked_at')} AS cur_at, id::text AS cur_id
     FROM monitor_checks
     WHERE monitor_id = $1 AND project_id = $2 AND ($3::timestamptz IS NULL OR (checked_at, id) < ($3::timestamptz, $4::uuid))
     ORDER BY checked_at DESC, id DESC LIMIT $5`,
    [i.monitorId, i.projectId, i.after?.at ?? null, i.after?.id ?? null, i.limit + 1],
  );
  return page(r.rows, i.limit, (k) => ({
    id: k.id, checkedAt: k.checked_at, class: k.class, status: k.status, ms: k.ms, errorCode: k.error_code, bytes: k.bytes, assertions: k.assertions,
    transition: k.transition,
  }));
}
