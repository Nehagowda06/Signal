import { randomUUID } from 'node:crypto';
import {
  advanceMonitor, scrubText, type Assertion, type AssertionResult, type CheckClass, type CheckErrorCode, type EvidenceValue,
  type CorsSpec, type Finding, type MonitorState, type StatusRange,
} from '@signal/shared';
import { enqueueAlert, recordFindings } from './detect';
import type { Pool } from './pool';
import { clientOf, withGlobalTx, withWorkerTx, type WorkerTx } from './tx';

// Monitor runner side (role worker_monitor): claim due monitors, record results. Core side (role worker_core): turn a
// monitor state change into an incident. No HTTP in here; SQL lives in packages/db only.

export interface DueMonitor {
  id: string;
  projectId: string;
  environmentId: string;
  url: string;
  host: string;
  timeoutMs: number;
  expectedStatus: StatusRange[];
  latencyThresholdMs: number | null;
  assertions: Assertion[];
  configVersion: number;
  /** Set for a CORS check (P3.6) only. */
  cors?: CorsSpec;
  /** Fencing token: only the holder may record a result. */
  leaseId: string;
}

interface DueRow {
  id: string; project_id: string; environment_id: string; url: string; host: string; timeout_ms: number; expected_status: StatusRange[];
  latency_threshold_ms: number | null; assertions: Assertion[]; config_version: number; lease_id: string; cors: CorsSpec | null;
}

/**
 * Claim up to `limit` due monitors (cross-project; FOR UPDATE SKIP LOCKED → two schedulers never get the same one).
 * In the SAME statement next_run_at moves to now + interval ± 10% jitter: a missed run is skipped, never replayed as a
 * burst. The lease only fences result recording + crash reclaim. Safe for retry: re-running after a crash just claims
 * whatever is due.
 */
export async function claimDueMonitors(
  pool: Pool, o: { now: Date; limit: number; leaseMs: number; workerId: string },
): Promise<DueMonitor[]> {
  return withGlobalTx(pool, async (tx) => {
    const r = await clientOf(tx).query<DueRow>(
      `WITH due AS (
         SELECT id FROM monitors
         WHERE enabled AND next_run_at <= $1 AND lease_id IS NULL
         ORDER BY next_run_at, id LIMIT $2 FOR UPDATE SKIP LOCKED)
       UPDATE monitors m SET
         next_run_at = $1::timestamptz + (m.interval_s * (0.9 + random() * 0.2)) * interval '1 second',
         lease_id = gen_random_uuid(), leased_until = $1::timestamptz + ($3::int * interval '1 millisecond'), leased_by = $4,
         claim_count = m.claim_count + 1
       FROM due WHERE m.id = due.id
       RETURNING m.id, m.project_id, m.environment_id, m.url, m.host, m.timeout_ms, m.expected_status, m.latency_threshold_ms, m.assertions,
         m.config_version, m.lease_id, m.cors`,
      [o.now.toISOString(), o.limit, o.leaseMs, o.workerId],
    );
    return r.rows.map((x): DueMonitor => ({
      id: x.id, projectId: x.project_id, environmentId: x.environment_id, url: x.url, host: x.host, timeoutMs: x.timeout_ms,
      expectedStatus: x.expected_status, latencyThresholdMs: x.latency_threshold_ms, assertions: x.assertions, configVersion: x.config_version,
      leaseId: x.lease_id, ...(x.cors === null ? {} : { cors: x.cors }),
    }));
  });
}

/**
 * Crash recovery: leases that expired without a result. Fewer than `maxClaims` claims since the last result → due NOW
 * (one re-run). Otherwise (poison: it keeps killing the runner) → lease dropped, next run stays on its normal schedule.
 */
export async function reapExpiredLeases(pool: Pool, o: { now: Date; maxClaims: number }): Promise<{ rerun: number; abandoned: number }> {
  return withGlobalTx(pool, async (tx) => {
    const r = await clientOf(tx).query<{ rerun: boolean }>(
      `UPDATE monitors SET
         next_run_at = CASE WHEN claim_count < $2 THEN $1::timestamptz ELSE next_run_at END,
         claim_count = CASE WHEN claim_count < $2 THEN claim_count ELSE 0 END,
         lease_id = NULL, leased_until = NULL, leased_by = NULL
       WHERE lease_id IS NOT NULL AND leased_until < $1
       RETURNING (claim_count > 0) AS rerun`,
      [o.now.toISOString(), o.maxClaims],
    );
    const rerun = r.rows.filter((x) => x.rerun).length;
    return { rerun, abandoned: r.rows.length - rerun };
  });
}

/** Per-monitor advisory lock: recordCheck (state flips) and the incident sync serialize, so no stale 'down' reopens a recovered incident. */
async function lockMonitor(c: ReturnType<typeof clientOf>, monitorId: string): Promise<void> {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 9))', [`monitor:${monitorId}`]);
}

export interface CheckOutcome {
  class: CheckClass;
  status: number | null;
  ms: number | null;
  errorCode: CheckErrorCode | null;
  bytes: number | null;
  assertions: AssertionResult[];
}

export type RecordCheckResult = 'recorded' | 'stale';

/**
 * Check row + state change + `monitor` job (only on a state change) in ONE tx, in the monitor's project ctx.
 * Fenced: the monitor must still hold OUR lease, same config_version, still enabled — else the result is dropped
 * ('stale': lease expired and someone else re-ran it, or the user edited/disabled it meanwhile). The row lock
 * serializes concurrent recordings; the streaks are advanced from the locked row (no lost update).
 */
export async function recordCheck(pool: Pool, m: DueMonitor, r: CheckOutcome, now: Date): Promise<RecordCheckResult> {
  return withWorkerTx(pool, m.projectId, async (tx) => {
    const c = clientOf(tx);
    await lockMonitor(c, m.id);
    const cur = await c.query<{ state: MonitorState; fail_streak: number; pass_streak: number; fail_threshold: number; recover_threshold: number }>(
      `SELECT state, fail_streak, pass_streak, fail_threshold, recover_threshold FROM monitors
       WHERE id = $1 AND project_id = $2 AND lease_id = $3 AND config_version = $4 AND enabled FOR UPDATE`,
      [m.id, m.projectId, m.leaseId, m.configVersion],
    );
    const row = cur.rows[0];
    if (!row) return 'stale';
    const next = advanceMonitor(
      { state: row.state, failStreak: row.fail_streak, passStreak: row.pass_streak }, r.class, { fail: row.fail_threshold, recover: row.recover_threshold },
    );
    const checkId = randomUUID();
    const t = now.toISOString();
    await c.query(
      `UPDATE monitors SET state = $3, fail_streak = $4, pass_streak = $5,
         state_seq = state_seq + CASE WHEN $6::text IS NULL THEN 0 ELSE 1 END,
         state_changed_at = CASE WHEN $6::text IS NULL THEN state_changed_at ELSE $2::timestamptz END,
         last_checked_at = $2, last_class = $7, last_status = $8, last_ms = $9, last_error_code = $10,
         lease_id = NULL, leased_until = NULL, leased_by = NULL, claim_count = 0
       WHERE id = $1`,
      [m.id, t, next.state, next.failStreak, next.passStreak, next.transition, r.class, r.status, r.ms, r.errorCode],
    );
    await c.query(
      `INSERT INTO monitor_checks (id, monitor_id, project_id, environment_id, checked_at, class, status, ms, error_code, bytes, assertions, transition)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
      [checkId, m.id, m.projectId, m.environmentId, t, r.class, r.status, r.ms, r.errorCode, r.bytes, JSON.stringify(r.assertions), next.transition],
    );
    if (next.transition !== null) {
      await c.query(
        `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
         VALUES ($1, 'monitor', jsonb_build_object('monitor_id', $2::text, 'check_id', $3::text), 'monitor:' || $3::text, $4, $4)`,
        [m.projectId, m.id, checkId, t],
      );
    }
    return 'recorded';
  });
}

// ---- core side: monitor state → incident --------------------------------------------------------------------

export interface MonitorIncidentFacts {
  kind: 'http' | 'cors_check';
  /** CORS only: the first origin that failed the latest check, and what the server sent for it. */
  origin?: string;
  received?: string;
  id: string;
  environmentId: string;
  name: string;
  host: string;
  state: MonitorState;
  stateSeq: number;
  stateChangedAt: Date | null;
  lastClass: CheckClass | null;
  lastStatus: number | null;
  lastMs: number | null;
  lastErrorCode: string | null;
  failStreak: number;
}

export async function loadMonitorFacts(tx: WorkerTx, monitorId: string): Promise<MonitorIncidentFacts | null> {
  const r = await clientOf(tx).query<{
    id: string; environment_id: string; name: string; host: string; state: MonitorState; state_seq: number; state_changed_at: Date | null;
    last_class: CheckClass | null; last_status: number | null; last_ms: number | null; last_error_code: string | null; fail_streak: number;
    kind: 'http' | 'cors_check'; cors: CorsSpec | null; assertions: AssertionResult[] | null;
  }>(
    `SELECT id, environment_id, name, host, state, state_seq, state_changed_at, last_class, last_status, last_ms, last_error_code, fail_streak, kind, cors,
       (SELECT k.assertions FROM monitor_checks k WHERE k.monitor_id = monitors.id ORDER BY k.checked_at DESC, k.id LIMIT 1) AS assertions
     FROM monitors WHERE id = $1 AND project_id = $2 AND kind <> 'endpoint_probe'`, // a probe (P2.6) never opens an incident
    [monitorId, tx.projectId],
  );
  const x = r.rows[0];
  if (!x) return null;
  const failed = x.cors === null ? undefined : (x.assertions ?? []).find((a) => !a.ok);
  return {
    kind: x.kind, ...(failed === undefined ? {} : { origin: x.cors?.origins[failed.i] ?? '', received: failed.actual ?? '' }), id: x.id, environmentId: x.environment_id, name: x.name, host: x.host, state: x.state, stateSeq: x.state_seq, stateChangedAt: x.state_changed_at,
    lastClass: x.last_class, lastStatus: x.last_status, lastMs: x.last_ms, lastErrorCode: x.last_error_code, failStreak: x.fail_streak,
  };
}

export interface MonitorSyncResult {
  action: 'opened' | 'counted' | 'replayed' | 'resolved' | 'noop';
}

/**
 * Make the incident match the monitor's CURRENT state (not the job's payload): down → ensure one incident for this
 * outage (link key = monitor + transition number, so replays never recount and a later outage opens a new one);
 * up → resolve it (conditional UPDATE: only the winner enqueues the single recovery alert); unknown → nothing.
 * Order-free: jobs of a flapping monitor may run in any order and converge. Same tx as the alert job (outbox).
 */
export async function syncMonitorIncident(tx: WorkerTx, m: MonitorIncidentFacts, now: Date): Promise<MonitorSyncResult> {
  if (m.state === 'down') {
    const evidence: Record<string, EvidenceValue> = {
      monitor: scrubText(m.name, 80), target_host: scrubText(m.host, 120), consecutive_failures: m.failStreak,
      last_result: m.lastClass, last_error: m.lastErrorCode, last_status: m.lastStatus, last_ms: m.lastMs,
    };
    if (m.origin !== undefined) evidence.origin = scrubText(m.origin, 200);
    if (m.received !== undefined) evidence.received = scrubText(m.received, 200);
    const f: Finding = {
      kind: m.kind === 'cors_check' ? 'cors_misconfig' : 'monitor_down', subjectKey: m.id, severity: 'high', basis: 'evidence', confidence: 'high', linkKey: `m:${m.id}:${m.stateSeq}`,
      provider: 'monitor', eventId: null, deliveryId: null, seenAt: m.stateChangedAt ?? now, evidence,
    };
    const rec = await recordFindings(tx, m.environmentId, [f], now);
    return { action: rec.opened > 0 ? 'opened' : rec.linked > 0 ? 'counted' : 'replayed' };
  }
  if (m.state === 'up') {
    const r = await clientOf(tx).query<{ id: string }>(
      `UPDATE incidents SET status = 'resolved', resolved_at = $4, resolved_by = 'auto'
       WHERE project_id = $1 AND environment_id = $2 AND kind IN ('monitor_down', 'cors_misconfig') AND subject_key = $3 AND status IN ('open', 'acknowledged')
       RETURNING id`,
      [tx.projectId, m.environmentId, m.id, now.toISOString()],
    );
    for (const x of r.rows) await enqueueAlert(tx, x.id, 'resolved', now);
    return { action: r.rows.length > 0 ? 'resolved' : 'noop' };
  }
  return { action: 'noop' };
}

/** `monitor` job body: one project-scoped tx; deleted monitor → noop. */
export async function processMonitorJob(pool: Pool, o: { projectId: string; monitorId: string; now: Date }): Promise<MonitorSyncResult | 'gone'> {
  return withWorkerTx(pool, o.projectId, async (tx) => {
    // Same lock as recordCheck: the state read below cannot be older than a transition that already committed.
    await lockMonitor(clientOf(tx), o.monitorId);
    const facts = await loadMonitorFacts(tx, o.monitorId);
    if (!facts) return 'gone';
    return syncMonitorIncident(tx, facts, o.now);
  });
}

