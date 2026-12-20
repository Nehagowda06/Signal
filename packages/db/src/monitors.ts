import {
  PermanentError, type Assertion, type CorsSpec, type EnvKind, type MonitorKind, type MonitorState, type CheckClass, type StatusRange,
} from '@signal/shared';
import { canonicalJson } from './canon';
import { clientOf, type UserTx } from './tx';
import { page, stamp, type PageWindow, type Paged } from './dashboard';
import { appendAudit } from './users';

// API health monitors — dashboard side (UserTx; RLS: owner only). Runner side: monitor-worker.ts.
// SQL lives here only. Callers validated the body (zod) and the URL (validateTargetUrl) before getting here.

export interface MonitorConfig {
  name: string;
  url: string;
  /** Normalized hostname (per-target concurrency cap across projects). */
  host: string;
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatus: StatusRange[];
  latencyThresholdMs: number | null;
  assertions: Assertion[];
  /** Present = a CORS check (P3.6). Fixed at create: a monitor never changes kind. */
  cors?: CorsSpec | undefined;
  failThreshold: number;
  recoverThreshold: number;
  enabled: boolean;
}

export interface MonitorRecord extends MonitorConfig {
  id: string;
  environmentId: string;
  env: EnvKind;
  state: MonitorState;
  lastCheckedAt: Date | null;
  lastClass: CheckClass | null;
  lastStatus: number | null;
  lastMs: number | null;
  lastErrorCode: string | null;
  nextRunAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface Row {
  id: string; environment_id: string; env: EnvKind; name: string; url: string; host: string; interval_s: number; timeout_ms: number;
  expected_status: StatusRange[]; latency_threshold_ms: number | null; assertions: Assertion[]; fail_threshold: number; recover_threshold: number;
  enabled: boolean; state: MonitorState; last_checked_at: Date | null; last_class: CheckClass | null; last_status: number | null; last_ms: number | null;
  last_error_code: string | null; next_run_at: Date; created_at: Date; updated_at: Date; cors: CorsSpec | null;
}

const COLS = `m.id, m.environment_id, e.kind AS env, m.name, m.url, m.host, m.interval_s, m.timeout_ms, m.expected_status, m.latency_threshold_ms,
  m.assertions, m.fail_threshold, m.recover_threshold, m.enabled, m.state, m.last_checked_at, m.last_class, m.last_status, m.last_ms,
  m.last_error_code, m.next_run_at, m.created_at, m.updated_at, m.cors`;
const FROM = 'FROM monitors m JOIN environments e ON e.id = m.environment_id AND e.project_id = m.project_id';

const toRecord = (r: Row): MonitorRecord => ({
  ...(r.cors === null ? {} : { cors: r.cors }), id: r.id, environmentId: r.environment_id, env: r.env, name: r.name, url: r.url, host: r.host, intervalSeconds: r.interval_s, timeoutMs: r.timeout_ms,
  expectedStatus: r.expected_status, latencyThresholdMs: r.latency_threshold_ms, assertions: r.assertions, failThreshold: r.fail_threshold,
  recoverThreshold: r.recover_threshold, enabled: r.enabled, state: r.state, lastCheckedAt: r.last_checked_at, lastClass: r.last_class,
  lastStatus: r.last_status, lastMs: r.last_ms, lastErrorCode: r.last_error_code, nextRunAt: r.next_run_at, createdAt: r.created_at, updatedAt: r.updated_at,
});

const lockKey = (projectId: string): string => `monitors:${projectId}`;

/** Caller passed assertProjectAccess. Bounded by the per-project quota. */
export function listMonitors(tx: UserTx, projectId: string, env: EnvKind): Promise<MonitorRecord[]>;
export function listMonitors(tx: UserTx, projectId: string, env: EnvKind, window: PageWindow): Promise<Paged<MonitorRecord>>;
export async function listMonitors(tx: UserTx, projectId: string, env: EnvKind, window?: PageWindow): Promise<MonitorRecord[] | Paged<MonitorRecord>> {
  const w = window ?? { limit: 200 };
  const r = await clientOf(tx).query<Row & { cur_at: string; cur_id: string }>(
    `SELECT ${COLS}, ${stamp('m.created_at')} AS cur_at, m.id::text AS cur_id ${FROM}
     WHERE m.project_id = $1 AND e.kind = $2 AND m.kind <> 'endpoint_probe' AND ($3::timestamptz IS NULL OR (m.created_at, m.id) > ($3::timestamptz, $4::uuid))
     ORDER BY m.created_at, m.id LIMIT $5`,
    [projectId, env, w.after?.at ?? null, w.after?.id ?? null, w.limit + 1],
  );
  const paged = page(r.rows, w.limit, toRecord);
  return window === undefined ? paged.items : paged;
}

/** Own monitor of the project. Not found / not owned → not_found (404, never 403). */
export async function getMonitor(tx: UserTx, projectId: string, id: string): Promise<MonitorRecord> {
  const r = await clientOf(tx).query<Row>(`SELECT ${COLS} ${FROM} WHERE m.id = $1 AND m.project_id = $2`, [id, projectId]);
  const row = r.rows[0];
  if (!row) throw new PermanentError('not_found');
  return toRecord(row);
}

export interface CreateMonitorInput {
  projectId: string;
  env: EnvKind;
  config: MonitorConfig;
  /** 'endpoint_probe' (P2.6): bounded by its own unique index (one per environment), outside the monitor quota. Default 'http'. */
  kind?: MonitorKind;
  maxMonitors: number;
  now: Date;
  requestId?: string | undefined;
}

/**
 * Quota is checked under a per-project advisory lock (concurrent creates cannot exceed it). First run is scheduled
 * immediately so the user sees a result (or `blocked_target`) right away.
 */
export async function createMonitor(tx: UserTx, i: CreateMonitorInput): Promise<MonitorRecord> {
  const c = clientOf(tx);
  const e = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env]);
  const envId = e.rows[0]?.id;
  if (envId === undefined) throw new PermanentError('not_found');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [lockKey(i.projectId)]);
  const kind = i.kind ?? (i.config.cors === undefined ? 'http' : 'cors_check');
  if (kind !== 'endpoint_probe') {
    const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM monitors WHERE project_id = $1 AND kind <> 'endpoint_probe'", [i.projectId]);
    if (Number(n.rows[0]?.n) >= i.maxMonitors) throw new PermanentError('limit_reached');
  }
  const k = i.config;
  const ins = await c.query<{ id: string }>(
    `INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, latency_threshold_ms, assertions,
       fail_threshold, recover_threshold, enabled, next_run_at, kind, cors)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13, $14, $15, $16::jsonb) RETURNING id`,
    [i.projectId, envId, k.name, k.url, k.host, k.intervalSeconds, k.timeoutMs, JSON.stringify(k.expectedStatus), k.latencyThresholdMs,
      JSON.stringify(k.assertions), k.failThreshold, k.recoverThreshold, k.enabled, i.now.toISOString(), kind,
      k.cors === undefined ? null : JSON.stringify(k.cors)],
  );
  const id = ins.rows[0]?.id;
  if (id === undefined) throw new Error('monitor insert returned no row');
  await appendAudit(tx, { action: 'monitor.create', requestId: i.requestId, projectId: i.projectId, targetId: id });
  return getMonitor(tx, i.projectId, id);
}

export type MonitorPatch = Partial<MonitorConfig>;

/** Fields whose change invalidates history: state restarts at `unknown`, in-flight results are dropped (config_version). */
const JUDGING_FIELDS = ['url', 'host', 'timeoutMs', 'expectedStatus', 'latencyThresholdMs', 'assertions', 'failThreshold', 'recoverThreshold', 'cors'] as const;

/**
 * Partial update under a row lock (read → merge → write inside ONE tx, no lost update). Changing anything that judges
 * a check bumps config_version, resets state/streaks, drops the lease and schedules a run now; a late result of the old
 * config then fails the fence in recordCheck. Name-only edits touch nothing else.
 */
export async function updateMonitor(
  tx: UserTx, i: { projectId: string; id: string; patch: MonitorPatch; now: Date; requestId?: string | undefined },
): Promise<MonitorRecord> {
  const c = clientOf(tx);
  const cur = await c.query<Row>(`SELECT ${COLS} ${FROM} WHERE m.id = $1 AND m.project_id = $2 FOR UPDATE OF m`, [i.id, i.projectId]);
  const row = cur.rows[0];
  if (!row) throw new PermanentError('not_found');
  const old = toRecord(row);
  const p = i.patch;
  if (p.cors !== undefined && old.cors === undefined) throw new PermanentError('invalid_request'); // a health monitor cannot become a CORS check
  const next: MonitorConfig = {
    name: p.name ?? old.name, url: p.url ?? old.url, host: p.host ?? old.host, intervalSeconds: p.intervalSeconds ?? old.intervalSeconds,
    timeoutMs: p.timeoutMs ?? old.timeoutMs, expectedStatus: p.expectedStatus ?? old.expectedStatus,
    latencyThresholdMs: p.latencyThresholdMs === undefined ? old.latencyThresholdMs : p.latencyThresholdMs,
    assertions: p.assertions ?? old.assertions, failThreshold: p.failThreshold ?? old.failThreshold,
    recoverThreshold: p.recoverThreshold ?? old.recoverThreshold, enabled: p.enabled ?? old.enabled, cors: p.cors ?? old.cors,
  };
  // Compared with sorted keys: jsonb hands object keys back in its own order, which is not a change.
  const judging = JUDGING_FIELDS.some((f) => p[f] !== undefined && canonicalJson(p[f]) !== canonicalJson(old[f]));
  const reenabled = next.enabled && !old.enabled;
  const reset = judging || reenabled;
  await c.query(
    `UPDATE monitors SET name = $3, url = $4, host = $5, interval_s = $6, timeout_ms = $7, expected_status = $8::jsonb, latency_threshold_ms = $9,
       assertions = $10::jsonb, fail_threshold = $11, recover_threshold = $12, enabled = $13, updated_at = $14,
       config_version = config_version + CASE WHEN $15::boolean THEN 1 ELSE 0 END,
       state = CASE WHEN $15::boolean THEN 'unknown' ELSE state END,
       fail_streak = CASE WHEN $15::boolean THEN 0 ELSE fail_streak END,
       pass_streak = CASE WHEN $15::boolean THEN 0 ELSE pass_streak END,
       next_run_at = CASE WHEN $15::boolean THEN $14::timestamptz ELSE next_run_at END,
       lease_id = CASE WHEN $15::boolean THEN NULL ELSE lease_id END,
       leased_until = CASE WHEN $15::boolean THEN NULL ELSE leased_until END,
       leased_by = CASE WHEN $15::boolean THEN NULL ELSE leased_by END, cors = $16::jsonb
     WHERE id = $1 AND project_id = $2`,
    [i.id, i.projectId, next.name, next.url, next.host, next.intervalSeconds, next.timeoutMs, JSON.stringify(next.expectedStatus), next.latencyThresholdMs,
      JSON.stringify(next.assertions), next.failThreshold, next.recoverThreshold, next.enabled, i.now.toISOString(), reset,
      next.cors === undefined ? null : JSON.stringify(next.cors)],
  );
  await appendAudit(tx, { action: 'monitor.update', requestId: i.requestId, projectId: i.projectId, targetId: i.id });
  return getMonitor(tx, i.projectId, i.id);
}

/**
 * "Run now": only makes the row due; the monitor process does the fetch (safeFetch never runs in the API).
 * Safe for retry/double click (row lock): already due or in flight → no-op. A result younger than `minGapSeconds`
 * refuses, so run-now cannot beat the minimum interval against a target.
 */
export async function runMonitorNow(tx: UserTx, i: { projectId: string; id: string; now: Date; minGapSeconds: number }): Promise<MonitorRecord> {
  const c = clientOf(tx);
  const r = await c.query<{ enabled: boolean; in_flight: boolean; next_run_at: Date; last_checked_at: Date | null }>(
    'SELECT enabled, lease_id IS NOT NULL AS in_flight, next_run_at, last_checked_at FROM monitors WHERE id = $1 AND project_id = $2 FOR UPDATE',
    [i.id, i.projectId],
  );
  const m = r.rows[0];
  if (!m) throw new PermanentError('not_found');
  if (!m.enabled) throw new PermanentError('invalid_request');
  if (!m.in_flight && m.next_run_at > i.now) {
    const waitMs = m.last_checked_at === null ? 0 : m.last_checked_at.getTime() + i.minGapSeconds * 1000 - i.now.getTime();
    if (waitMs > 0) throw new PermanentError('rate_limited', { retryAfterSeconds: Math.ceil(waitMs / 1000) });
    await c.query('UPDATE monitors SET next_run_at = $3 WHERE id = $1 AND project_id = $2', [i.id, i.projectId, i.now.toISOString()]);
  }
  return getMonitor(tx, i.projectId, i.id);
}

/**
 * Delete + silently resolve its live incident (no "recovered" mail: nothing recovered, the monitor was removed).
 * Checks cascade. Idempotent: unknown id → not_found.
 */
export async function deleteMonitor(tx: UserTx, i: { projectId: string; id: string; now: Date; requestId?: string | undefined }): Promise<void> {
  const c = clientOf(tx);
  const m = await c.query<{ environment_id: string }>('SELECT environment_id FROM monitors WHERE id = $1 AND project_id = $2 FOR UPDATE', [i.id, i.projectId]);
  const envId = m.rows[0]?.environment_id;
  if (envId === undefined) throw new PermanentError('not_found');
  await c.query(
    `UPDATE incidents SET status = 'resolved', resolved_at = $4, resolved_by = 'user'
     WHERE project_id = $1 AND environment_id = $2 AND kind IN ('monitor_down', 'cors_misconfig') AND subject_key = $3 AND status IN ('open', 'acknowledged')`,
    [i.projectId, envId, i.id, i.now.toISOString()],
  );
  await c.query('DELETE FROM monitors WHERE id = $1 AND project_id = $2', [i.id, i.projectId]);
  await appendAudit(tx, { action: 'monitor.delete', requestId: i.requestId, projectId: i.projectId, targetId: i.id });
}
