import {
  scrubText, type AlertDecision, type AlertTransition, type EnvKind, type IncidentKind, type MailKind, type RecipientStatus,
  type Basis, type Confidence, type Severity,
} from '@signal/shared';
import type { Pool } from './pool';
import { clientOf, type WorkerTx } from './tx';

// Alert planning + sending repo (worker_core, project ctx). SQL lives here only. Business rules (rules/cooldown/cap
// order, templates, breaker) live in apps/worker. Locks: ONE tx-scoped advisory lock per project while planning
// (lockProjectAlerts) → decisions, cooldown claims and the daily cap are serialized per project; DB constraints
// (incident_alerts PK, outbox dedupe_key, cooldown PK) stay the backstop.

export async function lockProjectAlerts(tx: WorkerTx): Promise<void> {
  await clientOf(tx).query('SELECT pg_advisory_xact_lock(hashtextextended($1, 6))', [`alerts:${tx.projectId}`]);
}

export interface AlertIncident {
  id: string;
  environmentId: string;
  envKind: EnvKind;
  projectName: string;
  kind: IncidentKind;
  subjectKey: string;
  severity: Severity;
  basis: Basis;
  confidence: Confidence;
  status: 'open' | 'acknowledged' | 'resolved';
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedBy: 'auto' | 'user' | null;
  lastEvidence: Record<string, unknown> | null;
}

interface IncidentRow {
  id: string; environment_id: string; env_kind: EnvKind; name: string; kind: IncidentKind; subject_key: string; severity: Severity;
  basis: Basis; confidence: Confidence; status: AlertIncident['status']; occurrence_count: number; first_seen_at: Date; last_seen_at: Date;
  resolved_by: 'auto' | 'user' | null; last_evidence: Record<string, unknown> | null;
}

/** null = purged / not in this project. */
export async function loadAlertIncident(tx: WorkerTx, incidentId: string): Promise<AlertIncident | null> {
  const r = await clientOf(tx).query<IncidentRow>(
    `SELECT i.id, i.environment_id, e.kind AS env_kind, p.name, i.kind, i.subject_key, i.severity, i.basis, i.confidence, i.status,
            i.occurrence_count, i.first_seen_at, i.last_seen_at, i.resolved_by, i.last_evidence
     FROM incidents i
     JOIN environments e ON e.id = i.environment_id AND e.project_id = i.project_id
     JOIN projects p ON p.id = i.project_id
     WHERE i.id = $1 AND i.project_id = $2`,
    [incidentId, tx.projectId],
  );
  const x = r.rows[0];
  if (!x) return null;
  return {
    id: x.id, environmentId: x.environment_id, envKind: x.env_kind, projectName: x.name, kind: x.kind, subjectKey: x.subject_key,
    severity: x.severity, basis: x.basis, confidence: x.confidence, status: x.status, occurrenceCount: x.occurrence_count,
    firstSeenAt: x.first_seen_at, lastSeenAt: x.last_seen_at, resolvedBy: x.resolved_by, lastEvidence: x.last_evidence,
  };
}

export async function getAlertDecision(tx: WorkerTx, incidentId: string, transition: AlertTransition): Promise<AlertDecision | null> {
  const r = await clientOf(tx).query<{ decision: AlertDecision }>('SELECT decision FROM incident_alerts WHERE incident_id = $1 AND transition = $2', [incidentId, transition]);
  return r.rows[0]?.decision ?? null;
}

/** First decision wins (PK). false = someone decided already (replay) → caller must not mail again. */
export async function recordAlertDecision(
  tx: WorkerTx,
  d: { incidentId: string; environmentId: string; transition: AlertTransition; decision: AlertDecision; recipients: number; now: Date },
): Promise<boolean> {
  const r = await clientOf(tx).query(
    `INSERT INTO incident_alerts (incident_id, project_id, environment_id, transition, decision, recipients, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (incident_id, transition) DO NOTHING`,
    [d.incidentId, tx.projectId, d.environmentId, d.transition, d.decision, d.recipients, d.now.toISOString()],
  );
  return r.rowCount === 1;
}

/** Explicit rule row, or null (= default from code). */
export async function getRuleOverride(tx: WorkerTx, environmentId: string, kind: IncidentKind): Promise<boolean | null> {
  const r = await clientOf(tx).query<{ enabled: boolean }>('SELECT enabled FROM alert_rules WHERE environment_id = $1 AND kind = $2 AND project_id = $3', [environmentId, kind, tx.projectId]);
  return r.rows[0]?.enabled ?? null;
}

export async function loadEnvironmentKind(tx: WorkerTx, environmentId: string): Promise<{ kind: EnvKind; projectName: string } | null> {
  const r = await clientOf(tx).query<{ kind: EnvKind; name: string }>(
    'SELECT e.kind, p.name FROM environments e JOIN projects p ON p.id = e.project_id WHERE e.id = $1 AND e.project_id = $2',
    [environmentId, tx.projectId],
  );
  const x = r.rows[0];
  return x ? { kind: x.kind, projectName: x.name } : null;
}

/** Verified, unmuted, not suppressed. Ids only: addresses are read at send time. Bounded by the recipient cap. */
export async function listMailableRecipientIds(tx: WorkerTx): Promise<string[]> {
  const r = await clientOf(tx).query<{ id: string }>(
    `SELECT id FROM alert_recipients WHERE project_id = $1 AND status = 'verified' AND NOT is_email_suppressed(email) ORDER BY id LIMIT 100`,
    [tx.projectId],
  );
  return r.rows.map((x) => x.id);
}

/** Alert mails of this project created since `since` (cap input). Query: email_outbox_cap. */
export async function countProjectAlertMail(tx: WorkerTx, since: Date): Promise<number> {
  const r = await clientOf(tx).query<{ n: string }>(
    "SELECT count(*) AS n FROM email_outbox WHERE project_id = $1 AND kind <> 'verify' AND status <> 'cancelled' AND created_at > $2",
    [tx.projectId, since.toISOString()],
  );
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * Atomic cooldown claim for (environment, kind, subject): true = this caller owns the window (mail allowed);
 * false = another alert for the same subject went out within `cooldownMs`. One statement: concurrent callers
 * cannot both win.
 */
export async function claimCooldown(
  tx: WorkerTx,
  o: { environmentId: string; kind: IncidentKind; subjectKey: string; cooldownMs: number; now: Date },
): Promise<boolean> {
  const r = await clientOf(tx).query(
    `INSERT INTO alert_cooldowns (environment_id, project_id, kind, subject_key, last_alert_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (environment_id, kind, subject_key) DO UPDATE SET last_alert_at = EXCLUDED.last_alert_at
       WHERE alert_cooldowns.last_alert_at <= $5::timestamptz - ($6::bigint * interval '1 millisecond')`,
    [o.environmentId, tx.projectId, o.kind, o.subjectKey, o.now.toISOString(), o.cooldownMs],
  );
  return r.rowCount === 1;
}

/**
 * Queue one mail: outbox row + `mail` job in the SAME tx (outbox pattern). dedupe_key unique: the same logical mail
 * is never queued twice (replays, duplicate jobs). false = already queued.
 */
export async function queueMail(
  tx: WorkerTx,
  m: { recipientId: string; incidentId: string | null; kind: MailKind; dedupeKey: string; snapshot: Record<string, unknown>; now: Date },
): Promise<boolean> {
  const c = clientOf(tx);
  const now = m.now.toISOString();
  const ins = await c.query<{ id: string }>(
    `INSERT INTO email_outbox (project_id, recipient_id, incident_id, kind, dedupe_key, snapshot, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $7) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [tx.projectId, m.recipientId, m.incidentId, m.kind, m.dedupeKey, JSON.stringify(m.snapshot), now],
  );
  const id = ins.rows[0]?.id;
  if (id === undefined) return false;
  await c.query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at, max_attempts)
     VALUES ($1, 'mail', jsonb_build_object('outbox_id', $2::text), 'outbox:' || $2::text, $3, $3, 8)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [tx.projectId, id, now],
  );
  return true;
}

export interface PendingRecipient {
  id: string;
  status: RecipientStatus;
  nonce: string;
  expiresAt: Date;
  suppressed: boolean;
  projectName: string;
}

export async function loadRecipientForVerify(tx: WorkerTx, recipientId: string): Promise<PendingRecipient | null> {
  const r = await clientOf(tx).query<{ id: string; status: RecipientStatus; verify_nonce: string; verify_expires_at: Date; suppressed: boolean; project_name: string }>(
    `SELECT r.id, r.status, r.verify_nonce, r.verify_expires_at, is_email_suppressed(r.email) AS suppressed, p.name AS project_name
     FROM alert_recipients r JOIN projects p ON p.id = r.project_id WHERE r.id = $1 AND r.project_id = $2`,
    [recipientId, tx.projectId],
  );
  const x = r.rows[0];
  return x ? { id: x.id, status: x.status, nonce: x.verify_nonce, expiresAt: x.verify_expires_at, suppressed: x.suppressed, projectName: x.project_name } : null;
}

/** Who added a still-pending recipient. Read at send time and never stored with the mail. RLS allows only this case. */
export async function loadInviterEmail(tx: WorkerTx, recipientId: string): Promise<string | null> {
  const r = await clientOf(tx).query<{ email: string | null }>(
    `SELECT u.email FROM alert_recipients r JOIN users u ON u.id = r.created_by
     WHERE r.id = $1 AND r.project_id = $2 AND r.status = 'pending'`,
    [recipientId, tx.projectId],
  );
  return r.rows[0]?.email ?? null;
}

// ---- sending ---------------------------------------------------------------------------------------------

export interface OutboxForSend {
  id: string;
  kind: MailKind;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  attempts: number;
  snapshot: Record<string, unknown>;
  /** null = recipient removed. */
  recipient: { id: string; email: string; status: RecipientStatus; nonce: string; expiresAt: Date; suppressed: boolean } | null;
}

export async function loadOutboxForSend(tx: WorkerTx, outboxId: string): Promise<OutboxForSend | null> {
  const r = await clientOf(tx).query<{
    id: string; kind: MailKind; status: OutboxForSend['status']; attempts: number; snapshot: Record<string, unknown>;
    r_id: string | null; email: string | null; r_status: RecipientStatus | null; nonce: string | null; expires: Date | null; suppressed: boolean | null;
  }>(
    `SELECT o.id, o.kind, o.status, o.attempts, o.snapshot, r.id AS r_id, r.email, r.status AS r_status, r.verify_nonce AS nonce,
            r.verify_expires_at AS expires, is_email_suppressed(r.email) AS suppressed
     FROM email_outbox o LEFT JOIN alert_recipients r ON r.id = o.recipient_id AND r.project_id = o.project_id
     WHERE o.id = $1 AND o.project_id = $2`,
    [outboxId, tx.projectId],
  );
  const x = r.rows[0];
  if (!x) return null;
  const recipient = x.r_id !== null && x.email !== null && x.r_status !== null && x.nonce !== null && x.expires !== null
    ? { id: x.r_id, email: x.email, status: x.r_status, nonce: x.nonce, expiresAt: x.expires, suppressed: x.suppressed === true }
    : null;
  return { id: x.id, kind: x.kind, status: x.status, attempts: x.attempts, snapshot: x.snapshot, recipient };
}

const clipErr = (e: string): string => scrubText(e, 500);

/** Count an attempt + keep the (scrubbed) reason. Never touches a sent/cancelled row. */
export async function recordOutboxAttempt(tx: WorkerTx, id: string, error: string | null, now: Date): Promise<void> {
  await clientOf(tx).query(
    `UPDATE email_outbox SET attempts = attempts + 1, last_error = $2, updated_at = $3 WHERE id = $1 AND status IN ('pending', 'failed')`,
    [id, error === null ? null : clipErr(error), now.toISOString()],
  );
}

/** pending|failed → sent. false = was already sent/cancelled (duplicate run). */
export async function markOutboxSent(tx: WorkerTx, id: string, providerId: string | null, now: Date): Promise<boolean> {
  const r = await clientOf(tx).query(
    `UPDATE email_outbox SET status = 'sent', sent_at = $3, provider_message_id = $2, last_error = NULL, updated_at = $3
     WHERE id = $1 AND status IN ('pending', 'failed')`,
    [id, providerId !== null && /^[A-Za-z0-9_.:-]{1,200}$/.test(providerId) ? providerId : null, now.toISOString()],
  );
  return r.rowCount === 1;
}

/** Terminal: dashboard shows "alert not delivered". Replay of the dead job may still send (failed → sent). */
export async function markOutboxFailed(tx: WorkerTx, id: string, error: string, now: Date): Promise<void> {
  await clientOf(tx).query(
    `UPDATE email_outbox SET status = 'failed', last_error = $2, updated_at = $3 WHERE id = $1 AND status = 'pending'`,
    [id, clipErr(error), now.toISOString()],
  );
}

/** Recipient gone / unverified / muted / suppressed at send time: never mail. */
export async function markOutboxCancelled(tx: WorkerTx, id: string, reason: string, now: Date): Promise<void> {
  await clientOf(tx).query(
    `UPDATE email_outbox SET status = 'cancelled', last_error = $2, updated_at = $3 WHERE id = $1 AND status IN ('pending', 'failed')`,
    [id, clipErr(reason), now.toISOString()],
  );
}

/** Global send cap input: mails sent since `since`, all projects (outbox holds no address/body). Query: email_outbox_sent. */
export async function countSentSince(pool: Pool, since: Date): Promise<number> {
  const r = await pool.query<{ n: string }>("SELECT count(*) AS n FROM email_outbox WHERE status = 'sent' AND sent_at > $1", [since.toISOString()]);
  return Number(r.rows[0]?.n ?? 0);
}
