import { PermanentError, scrubText } from '@signal/shared';
import type { Pool } from './pool';

// Postgres queue (CLAUDE.md): leased via FOR UPDATE SKIP LOCKED, lease expiry + reclaim, attempts, run_after,
// dead-letter. Time is a PARAMETER (never now()) → fake clocks in tests. Every state change after claim is
// FENCED by lease_id: a worker that lost its lease (expired, reclaimed) cannot complete/fail/extend → no double effect.
// Handlers must be idempotent: lease expiry = at-least-once.

export interface ClaimedJob {
  id: string;
  projectId: string;
  queue: string;
  /** Ids only (never telemetry). Untrusted shape: handler validates. */
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  /** Fencing token for complete/fail/extend/release. */
  leaseId: string;
}

interface JobRow {
  id: string;
  project_id: string;
  queue: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  lease_id: string;
}

const toJob = (r: JobRow): ClaimedJob => ({
  id: r.id, projectId: r.project_id, queue: r.queue, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts, leaseId: r.lease_id,
});

const RETURNING = 'id, project_id, queue, payload, attempts, max_attempts, lease_id';
const UNIQUE_VIOLATION = '23505';

/**
 * Next status for a job that leaves `leased` without completing. Expression over alias j, params:
 * dead? → 'dead'. A newer pending job with the same (queue, dedupe_key) supersedes (handlers are state-based,
 * dedupe_key ⇒ same work) → 'done', else the partial unique index would reject going back to 'pending'.
 */
const NEXT_STATUS = (dead: string): string => `CASE
  WHEN ${dead} THEN 'dead'
  WHEN EXISTS (SELECT 1 FROM jobs p WHERE p.queue = j.queue AND p.dedupe_key = j.dedupe_key AND p.status = 'pending' AND p.id <> j.id) THEN 'done'
  ELSE 'pending' END`;

/** Retry a statement that can lose the race against a concurrent enqueue of the same dedupe_key (23505). */
async function retryUnique<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if ((err as { code?: unknown }).code === UNIQUE_VIOLATION && attempt < 3) continue;
      throw err;
    }
  }
}

export interface ReclaimResult {
  requeued: number;
  dead: number;
}

/**
 * Expired leases = worker crashed / hung. attempts was already counted at claim, so a poison job that keeps
 * killing workers still dead-letters. Bounded batch.
 */
export async function reclaimExpired(pool: Pool, o: { queue: string; limit: number; now: Date }): Promise<ReclaimResult> {
  const r = await retryUnique(() => pool.query<{ status: string }>(
    `WITH c AS (
       SELECT id FROM jobs WHERE queue = $1 AND status = 'leased' AND leased_until < $2
       ORDER BY leased_until, id LIMIT $3 FOR UPDATE SKIP LOCKED)
     UPDATE jobs j SET status = ${NEXT_STATUS('j.attempts >= j.max_attempts')},
       dead_at = CASE WHEN j.attempts >= j.max_attempts THEN $2::timestamptz END,
       run_after = $2, leased_until = NULL, leased_by = NULL, lease_id = NULL,
       last_error = 'lease expired (worker crashed or hung)'
     FROM c WHERE j.id = c.id RETURNING j.status`,
    [o.queue, o.now.toISOString(), o.limit],
  ));
  return { requeued: r.rows.filter((x) => x.status === 'pending').length, dead: r.rows.filter((x) => x.status === 'dead').length };
}

/** Claim up to `limit` runnable pending jobs. Query: jobs_claim index. attempts++ at claim (crash-safe accounting). */
export async function claimJobs(pool: Pool, o: { queue: string; limit: number; leaseMs: number; workerId: string; now: Date }): Promise<ClaimedJob[]> {
  if (o.limit <= 0) return [];
  const r = await pool.query<JobRow>(
    `WITH c AS (
       SELECT id FROM jobs WHERE queue = $1 AND status = 'pending' AND run_after <= $2
       ORDER BY run_after, id LIMIT $3 FOR UPDATE SKIP LOCKED)
     UPDATE jobs j SET status = 'leased', attempts = j.attempts + 1, leased_until = $4, leased_by = $5, lease_id = gen_random_uuid()
     FROM c WHERE j.id = c.id RETURNING ${RETURNING.replace(/(\w+)/g, 'j.$1')}`,
    [o.queue, o.now.toISOString(), o.limit, new Date(o.now.getTime() + o.leaseMs).toISOString(), o.workerId],
  );
  return r.rows.map(toJob);
}

/** Done. False = lease lost (expired + reclaimed): someone else owns the job now; our effects were idempotent. */
export async function completeJob(pool: Pool, job: ClaimedJob, now: Date): Promise<boolean> {
  const r = await pool.query(
    `UPDATE jobs SET status = 'done', completed_at = $3, leased_until = NULL, lease_id = NULL
     WHERE id = $1 AND lease_id = $2 AND status = 'leased'`,
    [job.id, job.leaseId, now.toISOString()],
  );
  return r.rowCount === 1;
}

/** Long job: push leased_until forward. False = lease lost → stop work. */
export async function extendLease(pool: Pool, job: ClaimedJob, o: { leaseMs: number; now: Date }): Promise<boolean> {
  const r = await pool.query(
    `UPDATE jobs SET leased_until = $3 WHERE id = $1 AND lease_id = $2 AND status = 'leased' AND leased_until >= $4`,
    [job.id, job.leaseId, new Date(o.now.getTime() + o.leaseMs).toISOString(), o.now.toISOString()],
  );
  return r.rowCount === 1;
}

/** Full-jitter exponential backoff: random() × min(cap, base × 2^(attempt-1)). random ∈ [0,1). */
export function backoffDelayMs(attempt: number, o: { baseMs: number; capMs: number; random: () => number }): number {
  const ceiling = Math.min(o.capMs, o.baseMs * 2 ** Math.min(Math.max(attempt - 1, 0), 30));
  return Math.floor(o.random() * ceiling);
}

export interface FailOptions {
  now: Date;
  /** Permanent error: retry cannot succeed → dead-letter immediately. */
  permanent: boolean;
  error: unknown;
  backoff: { baseMs: number; capMs: number; random: () => number };
}

export type FailResult = 'retry' | 'dead' | 'superseded' | 'lease_lost';

/** Sanitized, bounded last_error (I3): scrubText strips secrets/control chars. */
export function errorSummary(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const msg = err instanceof Error ? err.message : '';
  return scrubText(msg === '' ? name : `${name}: ${msg}`, 500);
}

/** Retry with backoff, or dead-letter (permanent / attempts exhausted). Fenced by lease. */
export async function failJob(pool: Pool, job: ClaimedJob, o: FailOptions): Promise<FailResult> {
  const delay = backoffDelayMs(job.attempts, o.backoff);
  const r = await retryUnique(() => pool.query<{ status: string }>(
    `UPDATE jobs j SET status = ${NEXT_STATUS('($4::boolean OR j.attempts >= j.max_attempts)')},
       dead_at = CASE WHEN $4::boolean OR j.attempts >= j.max_attempts THEN $3::timestamptz END,
       run_after = $5, leased_until = NULL, leased_by = NULL, lease_id = NULL, last_error = $6
     WHERE j.id = $1 AND j.lease_id = $2 AND j.status = 'leased' RETURNING j.status`,
    [job.id, job.leaseId, o.now.toISOString(), o.permanent, new Date(o.now.getTime() + delay).toISOString(), errorSummary(o.error)],
  ));
  const s = r.rows[0]?.status;
  if (s === undefined) return 'lease_lost';
  return s === 'pending' ? 'retry' : s === 'dead' ? 'dead' : 'superseded';
}

/** Give a claimed job back without burning an attempt: graceful shutdown (runAfter = now) or a handler deferral (runAfter later). */
export async function releaseJob(pool: Pool, job: ClaimedJob, runAfter: Date): Promise<boolean> {
  const r = await retryUnique(() => pool.query(
    `UPDATE jobs j SET status = ${NEXT_STATUS('false')}, attempts = GREATEST(j.attempts - 1, 0), run_after = $3,
       leased_until = NULL, leased_by = NULL, lease_id = NULL
     WHERE j.id = $1 AND j.lease_id = $2 AND j.status = 'leased'`,
    [job.id, job.leaseId, runAfter.toISOString()],
  ));
  return r.rowCount === 1;
}

export interface DeadJob {
  id: string;
  projectId: string;
  queue: string;
  attempts: number;
  lastError: string | null;
  deadAt: Date;
}

/** Dead-letter list (internal CLI). Keyset on (dead_at, id), bounded page. */
export async function listDeadJobs(pool: Pool, o: { limit: number; after?: { deadAt: Date; id: string } }): Promise<DeadJob[]> {
  const limit = Math.min(Math.max(o.limit, 1), 200);
  const r = await pool.query<{ id: string; project_id: string; queue: string; attempts: number; last_error: string | null; dead_at: Date }>(
    `SELECT id, project_id, queue, attempts, last_error, dead_at FROM jobs
     WHERE status = 'dead' AND ($1::timestamptz IS NULL OR (dead_at, id) > ($1::timestamptz, $2::uuid))
     ORDER BY dead_at, id LIMIT $3`,
    [o.after?.deadAt.toISOString() ?? null, o.after?.id ?? '00000000-0000-0000-0000-000000000000', limit],
  );
  return r.rows.map((x) => ({ id: x.id, projectId: x.project_id, queue: x.queue, attempts: x.attempts, lastError: x.last_error, deadAt: x.dead_at }));
}

export type ReplayResult = 'replayed' | 'not_dead' | 'already_pending';

/** Replay ONE dead job (internal CLI). Fresh attempts; handler idempotent. Same dedupe_key already pending → no-op. */
export async function replayJob(pool: Pool, id: string, now: Date): Promise<ReplayResult> {
  try {
    const r = await pool.query(
      `UPDATE jobs SET status = 'pending', attempts = 0, dead_at = NULL, run_after = $2, leased_until = NULL, leased_by = NULL, lease_id = NULL
       WHERE id = $1 AND status = 'dead'`,
      [id, now.toISOString()],
    );
    return r.rowCount === 1 ? 'replayed' : 'not_dead';
  } catch (err) {
    if ((err as { code?: unknown }).code === UNIQUE_VIOLATION) return 'already_pending';
    throw err;
  }
}

/** Validate a job payload field at the boundary (job payload = untrusted input). */
export function payloadId(payload: unknown, key: string): string {
  const v = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>)[key] : undefined;
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    throw new PermanentError('invalid_request', { message: `job payload: bad ${key}` });
  }
  return v;
}
