import { PermanentError, hashApiKey, parseApiKey, type EnvKind } from '@signal/shared';
import type { Pool } from './pool';
import { page, stamp, type PageWindow, type Paged } from './dashboard';
import { appendAudit } from './users';
import { clientOf, scopedTx, type UserTx } from './tx';

export interface ApiKeyRecord {
  id: string;
  label: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

interface KeyRow {
  id: string;
  label: string;
  prefix: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

const toRecord = (r: KeyRow): ApiKeyRecord => ({ id: r.id, label: r.label, prefix: r.prefix, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at });
const COLS = 'k.id, k.label, k.prefix, k.created_at, k.last_used_at, k.revoked_at';

/**
 * Keys of one environment (never the secret/hash), newest first. Revoked keys accumulate → keyset window (without one:
 * the newest 50). Caller must have passed assertProjectAccess for projectId.
 */
export function listApiKeys(tx: UserTx, projectId: string, env: EnvKind): Promise<ApiKeyRecord[]>;
export function listApiKeys(tx: UserTx, projectId: string, env: EnvKind, window: PageWindow): Promise<Paged<ApiKeyRecord>>;
export async function listApiKeys(tx: UserTx, projectId: string, env: EnvKind, window?: PageWindow): Promise<ApiKeyRecord[] | Paged<ApiKeyRecord>> {
  const w = window ?? { limit: 50 };
  const r = await clientOf(tx).query<KeyRow & { cur_at: string; cur_id: string }>(
    `SELECT ${COLS}, ${stamp('k.created_at')} AS cur_at, k.id::text AS cur_id
     FROM api_keys k JOIN environments e ON e.id = k.environment_id AND e.project_id = k.project_id
     WHERE k.project_id = $1 AND e.kind = $2 AND ($3::timestamptz IS NULL OR (k.created_at, k.id) < ($3::timestamptz, $4::uuid))
     ORDER BY k.created_at DESC, k.id DESC LIMIT $5`,
    [projectId, env, w.after?.at ?? null, w.after?.id ?? null, w.limit + 1],
  );
  const paged = page(r.rows, w.limit, toRecord);
  return window === undefined ? paged.items : paged;
}

/**
 * Store a key (hash only). ≤2 active per env: advisory lock per env + free-slot pick; the partial unique index
 * (environment_id, slot) WHERE revoked_at IS NULL enforces the cap in the DB even if the lock is bypassed.
 * Retry-safe: a failed/replayed call stores nothing or one extra key (bounded by the cap).
 */
export async function createApiKey(
  tx: UserTx,
  input: { projectId: string; env: EnvKind; label: string; prefix: string; hash: Uint8Array; requestId?: string },
): Promise<ApiKeyRecord> {
  const c = clientOf(tx);
  const env = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [input.projectId, input.env]);
  const envId = env.rows[0]?.id;
  if (envId === undefined) throw new PermanentError('not_found');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [`keys:${envId}`]);
  const slot = await c.query<{ s: number }>(
    `SELECT s FROM generate_series(1, 2) s
     WHERE NOT EXISTS (SELECT 1 FROM api_keys WHERE environment_id = $1 AND slot = s AND revoked_at IS NULL) ORDER BY s LIMIT 1`,
    [envId],
  );
  const free = slot.rows[0]?.s;
  if (free === undefined) throw new PermanentError('limit_reached');
  let row: KeyRow | undefined;
  try {
    const r = await c.query<KeyRow>(
      `INSERT INTO api_keys (project_id, environment_id, slot, label, prefix, key_hash, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, label, prefix, created_at, last_used_at, revoked_at`,
      [input.projectId, envId, free, input.label, input.prefix, Buffer.from(input.hash), tx.userId],
    );
    row = r.rows[0];
  } catch (err) {
    if ((err as { code?: unknown }).code === '23505') throw new PermanentError('limit_reached', { cause: err });
    throw err;
  }
  if (!row) throw new Error('key insert returned no row');
  await appendAudit(tx, { action: 'api_key.create', requestId: input.requestId, projectId: input.projectId, targetId: row.id });
  return toRecord(row);
}

/** Revoke (instant). Idempotent: already revoked → ok. Unknown / other project's key → not_found. */
export async function revokeApiKey(tx: UserTx, projectId: string, keyId: string, requestId?: string): Promise<void> {
  const c = clientOf(tx);
  const u = await c.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL', [keyId, projectId]);
  if (u.rowCount === 0) {
    const exists = await c.query('SELECT 1 FROM api_keys WHERE id = $1 AND project_id = $2', [keyId, projectId]);
    if (exists.rowCount === 0) throw new PermanentError('not_found');
    return;
  }
  await appendAudit(tx, { action: 'api_key.revoke', requestId, projectId, targetId: keyId });
}

export interface KeyIdentity {
  keyId: string;
  projectId: string;
  environmentId: string;
  env: EnvKind;
}

/**
 * Ingest identity = API key only (I2). null for malformed / unknown / revoked / project deleted / env mismatch:
 * caller returns ONE identical 401 for all. Lookup ctx = hash of the presented key (only that row visible);
 * project ctx is set only after the key matched. last_used write throttled to ≤1/key/min.
 * Format check short-circuits before DB: key shape is public, so no secret-dependent timing.
 */
export async function authenticateApiKey(pool: Pool, raw: string): Promise<KeyIdentity | null> {
  const parsed = parseApiKey(raw);
  if (!parsed) return null;
  const hex = Buffer.from(await hashApiKey(raw)).toString('hex');
  return scopedTx(pool, { 'app.key_hash': hex }, async (c) => {
    const k = await c.query<{ id: string; project_id: string; environment_id: string }>(
      'SELECT id, project_id, environment_id FROM api_keys WHERE key_hash = decode($1, \'hex\') AND revoked_at IS NULL',
      [hex],
    );
    const key = k.rows[0];
    if (!key) return null;
    await c.query("SELECT set_config('app.project_id', $1, true)", [key.project_id]);
    const e = await c.query<{ kind: EnvKind }>(
      `SELECT e.kind FROM environments e JOIN projects p ON p.id = e.project_id
       WHERE e.id = $1 AND p.deleted_at IS NULL`,
      [key.environment_id],
    );
    const kind = e.rows[0]?.kind;
    if (kind === undefined || kind !== parsed.env) return null;
    await c.query(
      "UPDATE api_keys SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')",
      [key.id],
    );
    return { keyId: key.id, projectId: key.project_id, environmentId: key.environment_id, env: kind };
  });
}
