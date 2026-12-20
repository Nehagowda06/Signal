import {
  newNonce, PermanentError, SUPPRESSED_REASON, type AuditAction, type EnvKind, type IncidentKind, type MailKind, type RecipientStatus,
  type UndeliveredReason,
} from '@signal/shared';
import type { PoolClient } from 'pg';
import { page, stamp, type PageCursor, type PageWindow, type Paged } from './dashboard';
import { appendAudit } from './users';
import { clientOf, withGlobalTx, type GlobalTx, type RecipientTx, type UserTx } from './tx';
import type { Pool } from './pool';

// Alert settings repo — dashboard side (UserTx), token links (RecipientTx), inbound bounces (GlobalTx).
// SQL lives here only. The planner/sender side is alert-worker.ts.

export interface RecipientRecord {
  id: string;
  email: string;
  status: RecipientStatus;
  /** Provider reported a hard bounce / complaint for this address: it is never mailed again. */
  suppressed: boolean;
  createdAt: Date;
  verifiedAt: Date | null;
  mutedAt: Date | null;
}

interface RecipientRow {
  id: string; email: string; status: RecipientStatus; suppressed: boolean; created_at: Date; verified_at: Date | null; muted_at: Date | null;
}

const COLS = 'id, email, status, is_email_suppressed(email) AS suppressed, created_at, verified_at, muted_at';
const toRecord = (r: RecipientRow): RecipientRecord => ({
  id: r.id, email: r.email, status: r.status, suppressed: r.suppressed, createdAt: r.created_at, verifiedAt: r.verified_at, mutedAt: r.muted_at,
});

const DAY_MS = 86_400_000;
const lockKey = (projectId: string): string => `recipients:${projectId}`;

/** Caller passed assertProjectAccess for projectId. Bounded by the per-project recipient cap. */
export function listRecipients(tx: UserTx, projectId: string): Promise<RecipientRecord[]>;
export function listRecipients(tx: UserTx, projectId: string, window: PageWindow): Promise<Paged<RecipientRecord>>;
export async function listRecipients(tx: UserTx, projectId: string, window?: PageWindow): Promise<RecipientRecord[] | Paged<RecipientRecord>> {
  const w = window ?? { limit: 100 };
  const r = await clientOf(tx).query<RecipientRow & { cur_at: string; cur_id: string }>(
    `SELECT ${COLS}, ${stamp('created_at')} AS cur_at, id::text AS cur_id FROM alert_recipients
     WHERE project_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
     ORDER BY created_at, id LIMIT $4`,
    [projectId, w.after?.at ?? null, w.after?.id ?? null, w.limit + 1],
  );
  const paged = page(r.rows, w.limit, toRecord);
  return window === undefined ? paged.items : paged;
}

/** `alert` job: planner turns it into the verification mail. dedupe: one pending per recipient (nonce read at plan time). */
async function enqueueVerify(c: PoolClient, projectId: string, recipientId: string, now: Date): Promise<void> {
  await c.query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'alert', jsonb_build_object('transition', 'verify', 'recipient_id', $2::text), 'verify:' || $2::text, $3, $3)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [projectId, recipientId, now.toISOString()],
  );
}

/**
 * Rotate the nonce (old link dies) + extend TTL + enqueue the verification mail, ATOMICALLY limited to
 * `maxPerDay` per recipient per rolling day (one conditional UPDATE: concurrent calls cannot exceed it).
 */
async function issueVerification(c: PoolClient, o: { projectId: string; recipientId: string; now: Date; ttlMs: number; maxPerDay: number }): Promise<void> {
  const now = o.now.toISOString();
  const r = await c.query(
    `UPDATE alert_recipients SET verify_nonce = $2, verify_expires_at = $3,
       verify_window_start = CASE WHEN verify_window_start <= $4::timestamptz - interval '1 day' THEN $4::timestamptz ELSE verify_window_start END,
       verify_window_count = CASE WHEN verify_window_start <= $4::timestamptz - interval '1 day' THEN 1 ELSE verify_window_count + 1 END
     WHERE id = $1 AND status = 'pending' AND (verify_window_start <= $4::timestamptz - interval '1 day' OR verify_window_count < $5)`,
    [o.recipientId, newNonce(), new Date(o.now.getTime() + o.ttlMs).toISOString(), now, o.maxPerDay],
  );
  if (r.rowCount !== 1) {
    const w = await c.query<{ verify_window_start: Date }>('SELECT verify_window_start FROM alert_recipients WHERE id = $1', [o.recipientId]);
    const start = w.rows[0]?.verify_window_start;
    const retry = start ? Math.max(1, Math.ceil((start.getTime() + DAY_MS - o.now.getTime()) / 1000)) : 3600;
    throw new PermanentError('rate_limited', { retryAfterSeconds: retry });
  }
  await enqueueVerify(c, o.projectId, o.recipientId, o.now);
}

export interface AddRecipientInput {
  projectId: string;
  email: string;
  maxRecipients: number;
  ttlMs: number;
  maxVerifyPerDay: number;
  now: Date;
  requestId?: string | undefined;
}

/**
 * Add (or re-issue verification for a still-pending) recipient. Serialized per project (advisory lock) so the cap
 * holds under concurrency; UNIQUE (project_id, email) is the backstop. Replay-safe: same email again = same row,
 * a new mail only while pending and within the daily verification limit. Nothing is mailed except the verification
 * mail to THIS address (planner), never alerts, until the recipient confirms.
 */
export async function addRecipient(tx: UserTx, i: AddRecipientInput): Promise<{ recipient: RecipientRecord; created: boolean }> {
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 3))', [lockKey(i.projectId)]);
  const existing = await c.query<RecipientRow>(`SELECT ${COLS} FROM alert_recipients WHERE project_id = $1 AND email = $2`, [i.projectId, i.email]);
  const found = existing.rows[0];
  if (found) {
    if (found.status === 'pending') await issueVerification(c, { projectId: i.projectId, recipientId: found.id, now: i.now, ttlMs: i.ttlMs, maxPerDay: i.maxVerifyPerDay });
    return { recipient: toRecord(found), created: false };
  }
  const n = await c.query<{ n: string }>('SELECT count(*) AS n FROM alert_recipients WHERE project_id = $1', [i.projectId]);
  if (Number(n.rows[0]?.n) >= i.maxRecipients) throw new PermanentError('limit_reached');
  const ins = await c.query<RecipientRow>(
    `INSERT INTO alert_recipients (project_id, email, verify_nonce, verify_expires_at, verify_window_start, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
    [i.projectId, i.email, newNonce(), new Date(i.now.getTime() + i.ttlMs).toISOString(), i.now.toISOString(), tx.userId],
  );
  const row = ins.rows[0];
  if (!row) throw new Error('recipient insert returned no row');
  await enqueueVerify(c, i.projectId, row.id, i.now);
  await appendAudit(tx, { action: 'recipient.add', requestId: i.requestId, projectId: i.projectId, targetId: row.id });
  return { recipient: toRecord(row), created: true };
}

/** New verification mail for a pending recipient (old link dies). Not pending → invalid_request. Limited per day. */
export async function resendVerification(
  tx: UserTx,
  i: { projectId: string; recipientId: string; ttlMs: number; maxVerifyPerDay: number; now: Date; requestId?: string | undefined },
): Promise<RecipientRecord> {
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 3))', [lockKey(i.projectId)]);
  const r = await c.query<RecipientRow>(`SELECT ${COLS} FROM alert_recipients WHERE id = $1 AND project_id = $2`, [i.recipientId, i.projectId]);
  const row = r.rows[0];
  if (!row) throw new PermanentError('not_found');
  if (row.status !== 'pending') throw new PermanentError('invalid_request');
  await issueVerification(c, { projectId: i.projectId, recipientId: row.id, now: i.now, ttlMs: i.ttlMs, maxPerDay: i.maxVerifyPerDay });
  await appendAudit(tx, { action: 'recipient.resend', requestId: i.requestId, projectId: i.projectId, targetId: row.id });
  return toRecord(row);
}

export async function removeRecipient(tx: UserTx, i: { projectId: string; recipientId: string; requestId?: string | undefined }): Promise<void> {
  const c = clientOf(tx);
  const d = await c.query('DELETE FROM alert_recipients WHERE id = $1 AND project_id = $2', [i.recipientId, i.projectId]);
  if (d.rowCount !== 1) throw new PermanentError('not_found');
  await appendAudit(tx, { action: 'recipient.remove', requestId: i.requestId, projectId: i.projectId, targetId: i.recipientId });
}

// ---- rules -------------------------------------------------------------------------------------------------

/** Explicit overrides of one environment (absent kind = default from code). Caller passed assertProjectAccess. */
export async function listRuleOverrides(tx: UserTx, projectId: string, env: EnvKind): Promise<Partial<Record<IncidentKind, boolean>>> {
  const r = await clientOf(tx).query<{ kind: IncidentKind; enabled: boolean }>(
    `SELECT r.kind, r.enabled FROM alert_rules r JOIN environments e ON e.id = r.environment_id AND e.project_id = r.project_id
     WHERE r.project_id = $1 AND e.kind = $2`,
    [projectId, env],
  );
  return Object.fromEntries(r.rows.map((x) => [x.kind, x.enabled]));
}

/** Atomic upsert (retry/duplicate safe: same value twice = no change). */
export async function setRuleOverride(
  tx: UserTx,
  i: { projectId: string; env: EnvKind; kind: IncidentKind; enabled: boolean; now: Date; requestId?: string | undefined },
): Promise<void> {
  const c = clientOf(tx);
  const e = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env]);
  const envId = e.rows[0]?.id;
  if (envId === undefined) throw new PermanentError('not_found');
  await c.query(
    `INSERT INTO alert_rules (environment_id, project_id, kind, enabled, updated_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (environment_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = EXCLUDED.updated_at`,
    [envId, i.projectId, i.kind, i.enabled, i.now.toISOString()],
  );
  await appendAudit(tx, { action: 'setting.alert_rule', requestId: i.requestId, projectId: i.projectId, targetId: envId });
}

/**
 * "Send test alert": enqueue ONE `alert` job (dedupe: one pending per environment). Needs ≥1 verified, unmuted recipient,
 * else invalid_request (nothing could be delivered).
 */
export async function enqueueTestAlert(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date; requestId?: string | undefined }): Promise<void> {
  const c = clientOf(tx);
  const e = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env]);
  const envId = e.rows[0]?.id;
  if (envId === undefined) throw new PermanentError('not_found');
  const n = await c.query<{ n: string }>("SELECT count(*) AS n FROM alert_recipients WHERE project_id = $1 AND status = 'verified'", [i.projectId]);
  if (Number(n.rows[0]?.n) === 0) throw new PermanentError('invalid_request');
  await c.query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'alert', jsonb_build_object('transition', 'test', 'environment_id', $2::text), 'test:' || $2::text, $3, $3)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [i.projectId, envId, i.now.toISOString()],
  );
  await appendAudit(tx, { action: 'alert.test' satisfies AuditAction, requestId: i.requestId, projectId: i.projectId, targetId: envId });
}

// ---- token links (verify / mute): ctx = one recipient row ---------------------------------------------------

export interface VerifyState {
  status: RecipientStatus;
  nonce: string;
  expiresAt: Date;
}

export async function getVerifyState(tx: RecipientTx): Promise<VerifyState | null> {
  const r = await clientOf(tx).query<{ status: RecipientStatus; verify_nonce: string; verify_expires_at: Date }>(
    'SELECT status, verify_nonce, verify_expires_at FROM alert_recipients WHERE id = $1',
    [tx.recipientId],
  );
  const row = r.rows[0];
  return row ? { status: row.status, nonce: row.verify_nonce, expiresAt: row.verify_expires_at } : null;
}

/**
 * pending → verified, ONLY if the presented nonce is still current and not expired (the caller already checked the
 * HMAC against it). One conditional UPDATE: single use (nonce rotated), two clicks → second gets false.
 */
export async function completeVerification(tx: RecipientTx, nonce: string, now: Date): Promise<boolean> {
  const r = await clientOf(tx).query(
    `UPDATE alert_recipients SET status = 'verified', verified_at = $3, verify_nonce = $4
     WHERE id = $1 AND status = 'pending' AND verify_nonce = $2 AND verify_expires_at > $3`,
    [tx.recipientId, nonce, now.toISOString(), newNonce()],
  );
  return r.rowCount === 1;
}

/** verified → muted. Idempotent: already muted → true. Pending/unknown → false (nothing to mute). */
export async function muteRecipient(tx: RecipientTx, now: Date): Promise<boolean> {
  const c = clientOf(tx);
  await c.query("UPDATE alert_recipients SET status = 'muted', muted_at = $2 WHERE id = $1 AND status = 'verified'", [tx.recipientId, now.toISOString()]);
  const r = await c.query<{ status: RecipientStatus }>('SELECT status FROM alert_recipients WHERE id = $1', [tx.recipientId]);
  return r.rows[0]?.status === 'muted';
}

// ---- inbound provider events (bounce / complaint): global tables --------------------------------------------

export type BounceResult = 'applied' | 'replayed';

/**
 * Replay guard + suppression in ONE tx: the event id is recorded only if the suppression committed with it
 * (no lost suppression on a crash between the two). Same event id again → 'replayed', no change.
 */
export async function applySuppression(
  pool: Pool,
  i: { provider: string; eventId: string; emails: readonly string[]; reason: 'bounce' | 'complaint'; now: Date },
): Promise<BounceResult> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(i.eventId)) throw new PermanentError('invalid_request', { message: 'bad inbound event id' });
  return withGlobalTx(pool, async (tx: GlobalTx) => {
    const c = clientOf(tx);
    const first = await c.query(
      'INSERT INTO inbound_webhook_events (provider, event_id, received_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [i.provider, i.eventId, i.now.toISOString()],
    );
    if (first.rowCount !== 1) return 'replayed';
    if (i.emails.length > 0) {
      await c.query(
        'INSERT INTO email_suppressions (email, reason, created_at) SELECT lower(e), $2, $3 FROM unnest($1::text[]) AS e ON CONFLICT DO NOTHING',
        [[...i.emails], i.reason, i.now.toISOString()],
      );
    }
    return 'applied';
  });
}

// ---- delivery failures (dashboard) --------------------------------------------------------------------------------

export interface UndeliveredAlert {
  id: string;
  kind: MailKind;
  /** null for verification mail (not tied to an environment). */
  environment: EnvKind | null;
  recipientId: string;
  incidentId: string | null;
  reason: UndeliveredReason;
  createdAt: Date;
  failedAt: Date;
}

/**
 * Mails of one project that will not arrive: send failed, or the address is suppressed. Muted / unverified cancels are
 * intentional → not listed. A replayed job that succeeds flips failed → sent and drops off. A failed verification mail drops off
 * once that address is verified (a later mail got through), so the warning does not outlive the problem. Query: email_outbox_undelivered.
 */
export async function listUndeliveredAlerts(tx: UserTx, i: { projectId: string; after?: PageCursor | undefined; limit: number }): Promise<Paged<UndeliveredAlert>> {
  const r = await clientOf(tx).query<{
    id: string; kind: UndeliveredAlert['kind']; env: EnvKind | null; recipient_id: string; incident_id: string | null;
    status: string; created_at: Date; updated_at: Date; cur_at: string; cur_id: string;
  }>(
    `SELECT id, kind, CASE WHEN kind = 'verify' THEN NULL ELSE snapshot->>'env' END AS env, recipient_id, incident_id, status,
            created_at, updated_at, ${stamp('created_at')} AS cur_at, id AS cur_id
     FROM email_outbox
     WHERE project_id = $1 AND status IN ('failed', 'cancelled') AND (status = 'failed' OR last_error = $2)
       AND NOT (kind = 'verify' AND status = 'failed' AND EXISTS (
             SELECT 1 FROM alert_recipients r WHERE r.project_id = email_outbox.project_id AND r.id = email_outbox.recipient_id AND r.verified_at IS NOT NULL))
       AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
     ORDER BY created_at DESC, id DESC LIMIT $5`,
    [i.projectId, SUPPRESSED_REASON, i.after?.at ?? null, i.after?.id ?? null, i.limit + 1],
  );
  return page(r.rows, i.limit, (x) => ({
    id: x.id, kind: x.kind, environment: x.env, recipientId: x.recipient_id, incidentId: x.incident_id,
    reason: x.status === 'failed' ? ('send_failed' as const) : ('address_suppressed' as const), createdAt: x.created_at, failedAt: x.updated_at,
  }));
}
