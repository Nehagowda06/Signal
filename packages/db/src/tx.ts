import { PermanentError, TransientError } from '@signal/shared';
import type { PoolClient } from 'pg';
import type { Pool } from './pool';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tenant ctx = proof of a user-scoped transaction. Repos REQUIRE it; only withUserTx makes one.
 * The raw client is hidden: SQL stays inside packages/db.
 */
export interface UserTx {
  readonly userId: string;
}

const clients = new WeakMap<object, PoolClient>();

/** Internal (not exported from index): repos get the client behind a UserTx. */
export function clientOf(tx: object): PoolClient {
  const c = clients.get(tx);
  if (!c) throw new PermanentError('internal_error', { message: 'unknown tx context' });
  return c;
}

const RETRYABLE_PG = new Set(['40001', '40P01']);
const TRANSIENT_PG = new Set(['57014', '57P01', '57P03', '53300', '08000', '08001', '08003', '08004', '08006']);
const TRANSIENT_NET = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);

function codeOf(err: unknown): string | undefined {
  const c = (err as { code?: unknown }).code;
  return typeof c === 'string' ? c : undefined;
}

function isPoolTimeout(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('timeout exceeded when trying to connect');
}

/** serialization/deadlock: retry whole tx. */
const isRetryable = (err: unknown): boolean => RETRYABLE_PG.has(codeOf(err) ?? '');

function isTransient(err: unknown): boolean {
  const c = codeOf(err) ?? '';
  return isRetryable(err) || TRANSIENT_PG.has(c) || TRANSIENT_NET.has(c) || isPoolTimeout(err);
}

export interface TxOptions {
  /** Max attempts on 40001/40P01 (default 3). */
  maxAttempts?: number;
  /** Cap for full-jitter backoff (ms, default 100). */
  backoffCapMs?: number;
}

/**
 * One short tx scoped to a verified user (SET LOCAL app.user_id → RLS).
 * Whole fn re-runs on 40001/40P01 (bounded, full jitter) → fn must be idempotent/side-effect free outside DB.
 * Transient DB failure → TransientError('db_unavailable'); anything else rethrown unchanged.
 */
export async function withUserTx<T>(pool: Pool, userId: string, fn: (tx: UserTx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  if (!UUID_RE.test(userId)) throw new PermanentError('internal_error', { message: 'invalid user id for tx context' });
  return scopedTx(pool, { 'app.user_id': userId }, (client) => {
    const tx: UserTx = { userId };
    clients.set(tx, client);
    return fn(tx);
  }, opts);
}

/**
 * INTERNAL (not exported from index): tx with arbitrary tenant GUCs, e.g. API-key lookup ctx.
 * Same retry/classification rules as withUserTx.
 */
export async function scopedTx<T>(pool: Pool, gucs: Readonly<Record<string, string>>, fn: (client: PoolClient) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const cap = opts.backoffCapMs ?? 100;
  for (let attempt = 1; ; attempt++) {
    try {
      return await runOnce(pool, gucs, fn);
    } catch (err) {
      if (isRetryable(err) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, Math.random() * Math.min(cap, 10 * 2 ** attempt)));
        continue;
      }
      if (isTransient(err)) throw new TransientError('db_unavailable', { cause: err });
      throw err;
    }
  }
}

async function runOnce<T>(pool: Pool, gucs: Readonly<Record<string, string>>, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let destroy: Error | undefined;
  // A checked-out client has no pool error listener: a backend kill / socket reset would be an uncaught
  // 'error' event (process crash). Record it instead; the connection is then destroyed on release.
  const onClientError = (e: Error): void => {
    destroy = e;
  };
  client.on('error', onClientError);
  try {
    await client.query('BEGIN');
    for (const [name, value] of Object.entries(gucs)) await client.query('SELECT set_config($1, $2, true)', [name, value]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      // Connection broken: destroy it (release(err)); the original error is what we rethrow.
      destroy = rollbackErr instanceof Error ? rollbackErr : new Error('rollback failed');
    }
    throw err;
  } finally {
    // Broken connection keeps its listener (late socket errors must stay handled); healthy one gets the pool's back.
    if (destroy === undefined) client.off('error', onClientError);
    client.release(destroy);
  }
}

/**
 * Tenant ctx of an authenticated API key (I1/I2): project + environment come from the key row, never the payload.
 * Only withIngestTx makes one; repos REQUIRE it.
 */
export interface IngestTx {
  readonly projectId: string;
  readonly environmentId: string;
  readonly env: 'test' | 'live';
}

/** One short tx scoped to the key's project (SET LOCAL app.project_id → RLS). Same retry rules as withUserTx. */
export async function withIngestTx<T>(
  pool: Pool,
  identity: { projectId: string; environmentId: string; env: 'test' | 'live' },
  fn: (tx: IngestTx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  if (!UUID_RE.test(identity.projectId) || !UUID_RE.test(identity.environmentId)) {
    throw new PermanentError('internal_error', { message: 'invalid ids for ingest context' });
  }
  return scopedTx(pool, { 'app.project_id': identity.projectId }, (client) => {
    const tx: IngestTx = { projectId: identity.projectId, environmentId: identity.environmentId, env: identity.env };
    clients.set(tx, client);
    return fn(tx);
  }, opts);
}

/**
 * Tenant ctx of a background worker handler: bound to ONE project (SET LOCAL app.project_id = the job's project).
 * worker_core RLS limits tenant-data reads and all incident writes to it (I1). Only withWorkerTx makes one.
 */
export interface WorkerTx {
  readonly projectId: string;
}

/** One short tx for a job handler. Same retry/classification rules as withUserTx. */
export async function withWorkerTx<T>(pool: Pool, projectId: string, fn: (tx: WorkerTx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  if (!UUID_RE.test(projectId)) throw new PermanentError('internal_error', { message: 'invalid project id for worker context' });
  return scopedTx(pool, { 'app.project_id': projectId }, (client) => {
    const tx: WorkerTx = { projectId };
    clients.set(tx, client);
    return fn(tx);
  }, opts);
}

/**
 * Tenant ctx of a signed-token link (verify / mute): bound to ONE recipient row (SET LOCAL app.recipient_id).
 * Made only AFTER the token's signature checked out; RLS then exposes exactly that row. Only withRecipientTx makes one.
 */
export interface RecipientTx {
  readonly recipientId: string;
}

export async function withRecipientTx<T>(pool: Pool, recipientId: string, fn: (tx: RecipientTx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  if (!UUID_RE.test(recipientId)) throw new PermanentError('internal_error', { message: 'invalid recipient id for tx context' });
  return scopedTx(pool, { 'app.recipient_id': recipientId }, (client) => {
    const tx: RecipientTx = { recipientId };
    clients.set(tx, client);
    return fn(tx);
  }, opts);
}

/** Tx with NO tenant ctx, for global (non-tenant) tables only: suppression list, inbound webhook replay guard. */
export interface GlobalTx {
  readonly global: true;
}

export async function withGlobalTx<T>(pool: Pool, fn: (tx: GlobalTx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  return scopedTx(pool, {}, (client) => {
    const tx: GlobalTx = { global: true };
    clients.set(tx, client);
    return fn(tx);
  }, opts);
}
