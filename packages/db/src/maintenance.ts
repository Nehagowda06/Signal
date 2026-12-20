// Background upkeep (P1.10): retention, purge of deleted projects, account deletion follow-up, stale mail outbox.
// Every statement is a bounded batch in its own short tx → resumable after a kill, safe to run twice or from two
// workers at once (deleting a deleted row is a no-op). Time is a parameter (fake clock in tests).
import type { PoolClient } from 'pg';
import type { Pool } from './pool';
import { scopedTx } from './tx';

const DAY_MS = 86_400_000;

/** The only transactions that may delete: SET LOCAL ROLE worker_retention (see migration retention_health). */
const maintenanceTx = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> => scopedTx(pool, { role: 'worker_retention' }, fn);

export interface BatchOptions {
  batch: number;
  maxBatches: number;
  /** Pause between batches: leaves room for ingest. */
  pauseMs: number;
}

/** Repeat a bounded delete until a short batch or the batch cap. */
async function drain(o: BatchOptions, step: () => Promise<number>): Promise<{ deleted: number; more: boolean }> {
  let deleted = 0;
  for (let i = 0; i < o.maxBatches; i++) {
    if (i > 0 && o.pauseMs > 0) await new Promise((r) => setTimeout(r, o.pauseMs));
    const n = await step();
    deleted += n;
    if (n < o.batch) return { deleted, more: false };
  }
  return { deleted, more: true };
}

// Fixed statements: table and column names are literals here, never input. $1 = cutoff, $2 = batch size.
const byAge = (table: string, column: string, extra = ''): string =>
  `DELETE FROM ${table} WHERE ctid IN (SELECT t.ctid FROM ${table} t WHERE t.${column} < $1 ${extra} ORDER BY t.${column} LIMIT $2)`;

/** `dedupe`: request ids are only needed while a replay can still arrive. */
type Window = 'data' | 'incidents' | 'replay' | 'dedupe';
const DEDUPE_DAYS = 2;

const RETENTION: readonly { name: string; sql: string; window: Window }[] = [
  { name: 'deliveries', sql: byAge('deliveries', 'first_received_at'), window: 'data' }, // outbound calls cascade
  {
    name: 'events', window: 'data',
    sql: byAge('events', 'created_at', 'AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.environment_id = t.environment_id AND d.provider = t.provider AND d.event_id = t.event_id)'),
  },
  { name: 'sdk_health', sql: byAge('sdk_health', 'updated_at'), window: 'data' },
  { name: 'daily_usage', sql: byAge('daily_usage', 'day'), window: 'data' },
  { name: 'monitor_checks', sql: byAge('monitor_checks', 'checked_at'), window: 'data' },
  { name: 'incidents', sql: byAge('incidents', 'resolved_at', "AND t.status = 'resolved'"), window: 'incidents' }, // links + alert decisions cascade
  { name: 'incident_links', sql: byAge('incident_links', 'created_at'), window: 'data' },
  { name: 'done_jobs', sql: byAge('jobs', 'completed_at', "AND t.status = 'done'"), window: 'data' },
  { name: 'dead_jobs', sql: byAge('jobs', 'dead_at', "AND t.status = 'dead'"), window: 'data' },
  { name: 'email_outbox', sql: byAge('email_outbox', 'updated_at', "AND t.status <> 'pending'"), window: 'data' },
  { name: 'alert_cooldowns', sql: byAge('alert_cooldowns', 'last_alert_at'), window: 'data' },
  { name: 'route_stats', sql: byAge('route_stats', 'bucket'), window: 'data' },
  { name: 'request_seen', sql: byAge('request_seen', 'received_at'), window: 'dedupe' },
  { name: 'route_names', sql: byAge('route_names', 'last_seen_at'), window: 'data' },
  { name: 'route_shapes', sql: byAge('route_shapes', 'last_seen_at'), window: 'data' },
  { name: 'request_usage', sql: byAge('request_usage', 'day'), window: 'data' },
  { name: 'third_party_checks', sql: byAge('third_party_checks', 'checked_at'), window: 'data' },
  { name: 'webhook_replay_guard', sql: byAge('inbound_webhook_events', 'received_at'), window: 'replay' },
];

export interface RetentionOptions extends BatchOptions {
  now: Date;
  /** Telemetry, check history, finished jobs and mails. */
  days: number;
  /** Resolved incidents. Open incidents are never removed. */
  incidentDays: number;
}

export interface RetentionResult {
  /** Rows removed per kind (only non-zero ones). */
  deleted: Record<string, number>;
  /** Kinds that hit the batch cap: the next run continues. */
  more: string[];
}

export async function runRetention(pool: Pool, o: RetentionOptions): Promise<RetentionResult> {
  const cutoff = (days: number): string => new Date(o.now.getTime() - days * DAY_MS).toISOString();
  const cutoffs: Record<Window, string> = { data: cutoff(o.days), incidents: cutoff(o.incidentDays), replay: cutoff(o.days), dedupe: cutoff(Math.min(DEDUPE_DAYS, o.days)) };
  const res: RetentionResult = { deleted: {}, more: [] };
  for (const r of RETENTION) {
    const out = await drain(o, () => maintenanceTx(pool, async (c) => (await c.query(r.sql, [cutoffs[r.window], o.batch])).rowCount ?? 0));
    if (out.deleted > 0) res.deleted[r.name] = out.deleted;
    if (out.more) res.more.push(r.name);
  }
  return res;
}

// $1 = environment ids, $2 = batch size. Big tables first; the final project delete cascades over what is left.
const PURGE: readonly string[] = [
  'DELETE FROM deliveries WHERE ctid IN (SELECT ctid FROM deliveries WHERE environment_id = ANY($1::uuid[]) LIMIT $2)',
  'DELETE FROM request_seen WHERE ctid IN (SELECT ctid FROM request_seen WHERE environment_id = ANY($1::uuid[]) LIMIT $2)',
  'DELETE FROM route_stats WHERE ctid IN (SELECT ctid FROM route_stats WHERE environment_id = ANY($1::uuid[]) LIMIT $2)',
  'DELETE FROM events WHERE ctid IN (SELECT ctid FROM events WHERE environment_id = ANY($1::uuid[]) LIMIT $2)',
  `DELETE FROM monitor_checks WHERE ctid IN (SELECT c.ctid FROM monitor_checks c
     WHERE c.monitor_id IN (SELECT id FROM monitors WHERE environment_id = ANY($1::uuid[])) LIMIT $2)`,
  'DELETE FROM incidents WHERE ctid IN (SELECT ctid FROM incidents WHERE environment_id = ANY($1::uuid[]) LIMIT $2)',
];

/**
 * Remove the data of soft-deleted projects, then the project row itself. Idempotent; a run that hits the batch cap
 * leaves the project for the next one. The audit log stays (append-only, no tenant data).
 */
export async function purgeDeletedProjects(pool: Pool, o: BatchOptions & { limit: number }): Promise<{ purged: number; pending: number }> {
  const due = await maintenanceTx(pool, (c) => c.query<{ id: string }>('SELECT id FROM projects WHERE deleted_at IS NOT NULL ORDER BY deleted_at, id LIMIT $1', [o.limit]));
  let purged = 0;
  for (const { id } of due.rows) {
    const envs = await maintenanceTx(pool, async (c) => (await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1', [id])).rows.map((r) => r.id));
    let more = false;
    for (const sql of PURGE) {
      const out = await drain(o, () => maintenanceTx(pool, async (c) => (await c.query(sql, [envs, o.batch])).rowCount ?? 0));
      more ||= out.more;
    }
    const jobs = await drain(o, () => maintenanceTx(pool, async (c) => (await c.query(
      'DELETE FROM jobs WHERE ctid IN (SELECT ctid FROM jobs WHERE project_id = $1 LIMIT $2)', [id, o.batch])).rowCount ?? 0));
    if (more || jobs.more) continue;
    purged += await maintenanceTx(pool, async (c) => (await c.query('DELETE FROM projects WHERE id = $1 AND deleted_at IS NOT NULL', [id])).rowCount ?? 0);
  }
  return { purged, pending: due.rows.length - purged };
}

/** Deleted accounts whose sign-in record still exists at the auth provider and is due for a try. */
export async function dueAccountDeletions(pool: Pool, o: { now: Date; limit: number }): Promise<{ userId: string; attempts: number }[]> {
  const r = await pool.query<{ id: string; auth_delete_attempts: number }>(
    `SELECT id, auth_delete_attempts FROM users
     WHERE deleted_at IS NOT NULL AND auth_deleted_at IS NULL AND (auth_delete_after IS NULL OR auth_delete_after <= $1)
     ORDER BY auth_delete_after NULLS FIRST, id LIMIT $2`,
    [o.now.toISOString(), o.limit],
  );
  return r.rows.map((x) => ({ userId: x.id, attempts: x.auth_delete_attempts }));
}

export async function markAuthDeleted(pool: Pool, userId: string, now: Date): Promise<void> {
  await pool.query('UPDATE users SET auth_deleted_at = $2, auth_delete_after = NULL WHERE id = $1 AND auth_deleted_at IS NULL', [userId, now.toISOString()]);
}

/** Retried without limit (a deletion must not be dropped), with a capped delay the caller computes. */
export async function deferAuthDeletion(pool: Pool, userId: string, retryAt: Date): Promise<void> {
  await pool.query('UPDATE users SET auth_delete_attempts = auth_delete_attempts + 1, auth_delete_after = $2 WHERE id = $1 AND auth_deleted_at IS NULL',
    [userId, retryAt.toISOString()]);
}

/**
 * Pending mails older than the threshold with nothing left to send them: job dead → mark the mail failed (the
 * dashboard then shows "alert not delivered"); no job at all → queue one again.
 */
export async function sweepStaleOutbox(pool: Pool, o: { now: Date; olderThanMs: number; limit: number }): Promise<{ failed: number; requeued: number }> {
  const before = new Date(o.now.getTime() - o.olderThanMs).toISOString();
  // No delete here: the core worker's own rights are enough (writes use each project's context).
  return scopedTx(pool, {}, async (c) => {
    const stale = await c.query<{ id: string; project_id: string; dead: boolean }>(
      `SELECT o.id, o.project_id,
              EXISTS (SELECT 1 FROM jobs d WHERE d.queue = 'mail' AND d.dedupe_key = 'outbox:' || o.id::text AND d.status = 'dead') AS dead
       FROM email_outbox o
       WHERE o.status = 'pending' AND o.updated_at < $1
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.queue = 'mail' AND j.dedupe_key = 'outbox:' || o.id::text AND j.status IN ('pending', 'leased'))
       ORDER BY o.updated_at LIMIT $2`,
      [before, o.limit],
    );
    let failed = 0;
    let requeued = 0;
    for (const s of stale.rows) {
      // Writes use the project's own worker context (existing policies).
      await c.query('SELECT set_config($1, $2, true)', ['app.project_id', s.project_id]);
      if (s.dead) {
        failed += (await c.query("UPDATE email_outbox SET status = 'failed', last_error = 'send job exhausted its retries', updated_at = $2 WHERE id = $1 AND status = 'pending'",
          [s.id, o.now.toISOString()])).rowCount ?? 0;
      } else {
        requeued += (await c.query(
          `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at, max_attempts)
           VALUES ($1, 'mail', jsonb_build_object('outbox_id', $2::text), 'outbox:' || $2::text, $3, $3, 8)
           ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
          [s.project_id, s.id, o.now.toISOString()])).rowCount ?? 0;
      }
    }
    return { failed, requeued };
  });
}
