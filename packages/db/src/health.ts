// Self-health (P1.10): each worker writes its own heartbeat with counts about its own queue. The API only reads those
// rows, so it never needs cross-tenant access to jobs, mails or monitors.
import type { Pool } from './pool';

export type WorkerKind = 'core' | 'monitor';

export interface CoreStats {
  pending: number;
  dead: number;
  /** Run time of the oldest job that is due and not yet picked up; null = nothing waiting. */
  oldestDueAt: string | null;
  mailFailed24h: number;
  accountDeletionsPending: number;
}

export interface MonitorStats {
  due: number;
  oldestDueAt: string | null;
}

export async function beat(pool: Pool, kind: WorkerKind, stats: CoreStats | MonitorStats, now: Date): Promise<void> {
  await pool.query(
    `INSERT INTO worker_heartbeats (kind, beat_at, stats) VALUES ($1, $2, $3)
     ON CONFLICT (kind) DO UPDATE SET beat_at = EXCLUDED.beat_at, stats = EXCLUDED.stats`,
    [kind, now.toISOString(), JSON.stringify(stats)],
  );
}

/** Counts over the queues this worker actually consumes (an unconfigured mail queue must not read as lag). */
export async function coreStats(pool: Pool, o: { queues: readonly string[]; now: Date }): Promise<CoreStats> {
  const r = await pool.query<{ pending: number; dead: number; oldest: Date | null; mail_failed: number; deletions: number }>(
    `SELECT
       (SELECT count(*)::int FROM jobs WHERE status = 'pending') AS pending,
       (SELECT count(*)::int FROM jobs WHERE status = 'dead') AS dead,
       (SELECT min(run_after) FROM jobs WHERE status = 'pending' AND queue = ANY($1::text[]) AND run_after <= $2) AS oldest,
       (SELECT count(*)::int FROM email_outbox WHERE status = 'failed' AND updated_at >= $2::timestamptz - interval '24 hours') AS mail_failed,
       (SELECT count(*)::int FROM users WHERE deleted_at IS NOT NULL AND auth_deleted_at IS NULL) AS deletions`,
    [[...o.queues], o.now.toISOString()],
  );
  const x = r.rows[0];
  return {
    pending: x?.pending ?? 0, dead: x?.dead ?? 0, oldestDueAt: x?.oldest?.toISOString() ?? null,
    mailFailed24h: x?.mail_failed ?? 0, accountDeletionsPending: x?.deletions ?? 0,
  };
}

export async function monitorStats(pool: Pool, now: Date): Promise<MonitorStats> {
  const r = await pool.query<{ due: number; oldest: Date | null }>(
    'SELECT count(*)::int AS due, min(next_run_at) AS oldest FROM monitors WHERE enabled AND next_run_at <= $1', [now.toISOString()]);
  return { due: r.rows[0]?.due ?? 0, oldestDueAt: r.rows[0]?.oldest?.toISOString() ?? null };
}

export interface Heartbeat {
  kind: WorkerKind;
  beatAt: Date;
  stats: Record<string, unknown>;
}

export async function readHeartbeats(pool: Pool): Promise<Heartbeat[]> {
  const r = await pool.query<{ kind: WorkerKind; beat_at: Date; stats: Record<string, unknown> }>('SELECT kind, beat_at, stats FROM worker_heartbeats');
  return r.rows.map((x) => ({ kind: x.kind, beatAt: x.beat_at, stats: x.stats }));
}
