import type { AuditAction } from '@signal/shared';
import { clientOf, withUserTx, type UserTx } from './tx';
import type { Pool } from './pool';

export interface UserRecord {
  id: string;
  email: string | null;
  createdAt: Date;
  /** Present only for a deleted account (the id-only tombstone). Callers must refuse it. */
  deleted?: true;
}

interface UserRow {
  id: string;
  email: string | null;
  created_at: Date;
  inserted?: boolean;
  deleted?: boolean;
}

const toRecord = (r: UserRow): UserRecord => ({ id: r.id, email: r.email, createdAt: r.created_at, ...(r.deleted === true ? { deleted: true as const } : {}) });

/** Append-only audit row, actor = tx user (RLS enforces). Same tx as the change it records. */
export async function appendAudit(
  tx: UserTx,
  entry: { action: AuditAction; requestId?: string | undefined; projectId?: string | undefined; targetId?: string | undefined },
): Promise<void> {
  await clientOf(tx).query('INSERT INTO audit_log (actor_user_id, action, request_id, project_id, target_id) VALUES ($1, $2, $3, $4, $5)', [
    tx.userId,
    entry.action,
    entry.requestId ?? null,
    entry.projectId ?? null,
    entry.targetId ?? null,
  ]);
}

/** Own row only (RLS). Another user's id → null (caller maps to 404). */
export async function getUser(tx: UserTx, id: string): Promise<UserRecord | null> {
  const r = await clientOf(tx).query<UserRow>('SELECT id, email, created_at, deleted_at IS NOT NULL AS deleted FROM users WHERE id = $1', [id]);
  const row = r.rows[0];
  return row ? toRecord(row) : null;
}

/**
 * Map verified Supabase `sub` → users row. Safe for retry/duplicate/concurrent first login:
 * single atomic upsert (PK conflict), no check-then-insert; audit row written only by the
 * request that actually inserted (xmax = 0), in the same tx. No write when nothing changed.
 */
export async function ensureUser(pool: Pool, input: { userId: string; email: string | null; requestId?: string }): Promise<UserRecord> {
  return withUserTx(pool, input.userId, async (tx) => {
    const c = clientOf(tx);
    const up = await c.query<UserRow>(
      `INSERT INTO users (id, email) VALUES ($1, $2)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, updated_at = now()
         WHERE users.deleted_at IS NULL AND users.email IS DISTINCT FROM EXCLUDED.email
       RETURNING id, email, created_at, (xmax = 0) AS inserted`,
      [input.userId, input.email],
    );
    const row = up.rows[0];
    if (row) {
      if (row.inserted === true) {
        await appendAudit(tx, { action: 'user.first_seen', requestId: input.requestId });
      }
      return toRecord(row);
    }
    // Existing row, nothing changed (conflict WHERE false → no RETURNING row).
    const existing = await getUser(tx, input.userId);
    if (!existing) throw new Error('user vanished after upsert'); // only if deleted concurrently → caller retries request
    return existing;
  });
}

/**
 * Account deletion, request side: every project soft-deleted and its keys revoked, the user turned into an id-only
 * tombstone (email removed) in ONE tx. Data purge and removal of the sign-in record follow in worker_core.
 * Same lock as createProject → a concurrent create cannot leave a project behind. Safe for retry.
 */
export async function deleteAccount(tx: UserTx, requestId?: string): Promise<void> {
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [`projects:${tx.userId}`]);
  await c.query(
    `UPDATE api_keys SET revoked_at = now()
     WHERE revoked_at IS NULL AND project_id IN (SELECT id FROM projects WHERE owner_id = $1 AND deleted_at IS NULL)`,
    [tx.userId],
  );
  await c.query('UPDATE projects SET deleted_at = now() WHERE owner_id = $1 AND deleted_at IS NULL', [tx.userId]);
  const u = await c.query('UPDATE users SET deleted_at = now(), email = NULL, updated_at = now() WHERE id = $1 AND deleted_at IS NULL', [tx.userId]);
  if (u.rowCount === 1) await appendAudit(tx, { action: 'account.delete', requestId });
}

export interface AuditEntry {
  /** bigint as text (keyset position). */
  id: string;
  action: string;
  projectId: string | null;
  targetId: string | null;
  requestId: string | null;
  createdAt: Date;
}

/** The caller's OWN actions, newest first, keyset by id. Filtered here and by RLS (2nd layer). */
export async function listOwnAudit(tx: UserTx, i: { before?: string | undefined; limit: number }): Promise<{ items: AuditEntry[]; next: string | null }> {
  const r = await clientOf(tx).query<{ id: string; action: string; project_id: string | null; target_id: string | null; request_id: string | null; created_at: Date }>(
    `SELECT id::text AS id, action, project_id, target_id, request_id, created_at FROM audit_log
     WHERE actor_user_id = $1 AND id < $2::bigint ORDER BY audit_log.id DESC LIMIT $3`,
    [tx.userId, i.before ?? '9223372036854775807', i.limit + 1],
  );
  const items = r.rows.slice(0, i.limit).map((x) => ({
    id: x.id, action: x.action, projectId: x.project_id, targetId: x.target_id, requestId: x.request_id, createdAt: x.created_at,
  }));
  return { items, next: r.rows.length > i.limit ? (items.at(-1)?.id ?? null) : null };
}

export { withUserTx, type UserTx };
