import type { EnvKind } from './product';
import { INCIDENT_KINDS, type IncidentKind } from './detect';

// Alert vocabulary shared by db (stores it), worker (plans + sends) and api (settings). Defined once.
// Web-standard APIs only (crypto.subtle, TextEncoder, btoa/atob).

/** Live defaults ON (spec P1.6 + `monitor_down` from P1.7 + `payment_not_applied` from P2.4 + `env_var_missing` from P2.5 + `email_status_not_applied` from P2.7). Others (slow, outbound_*) default OFF. */
export const ALERT_DEFAULT_LIVE_KINDS: readonly IncidentKind[] = [
  'failed', 'incomplete', 'double_processed', 'signature_invalid', 'unverified', 'env_mismatch', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_incomplete', 'auth_failure_spike', 'third_party_unexpected',
];

/** Test environment alerts default OFF (I10). */
export const defaultAlertEnabled = (env: EnvKind, kind: IncidentKind): boolean => env === 'live' && ALERT_DEFAULT_LIVE_KINDS.includes(kind);

/** Only vocabulary kinds ever alert a customer. Anything else (e.g. our own `internal_error`) never does (I11). */
export const isAlertableKind = (kind: string): kind is IncidentKind => (INCIDENT_KINDS as readonly string[]).includes(kind);

/** Outbox cancel reason the dashboard reports as undelivered (worker writes it, db filters on it). */
export const SUPPRESSED_REASON = 'address suppressed (bounce or complaint)';

/** Why an alert mail did not reach its recipient. Raw send errors are never exposed (may name our mail host). */
export const UNDELIVERED_REASONS = ['send_failed', 'address_suppressed'] as const;
export type UndeliveredReason = (typeof UNDELIVERED_REASONS)[number];

export const ALERT_TRANSITIONS = ['opened', 'resolved'] as const;
export type AlertTransition = (typeof ALERT_TRANSITIONS)[number];

/** Job payload `transition` of the `alert` queue: incident transitions + non-incident mails. */
export const ALERT_JOB_KINDS = ['opened', 'resolved', 'verify', 'test'] as const;
export type AlertJobKind = (typeof ALERT_JOB_KINDS)[number];

/** Why an incident transition did (not) mail. Stored once per (incident, transition) → visible, never silent (I14). */
export const ALERT_DECISIONS = ['planned', 'rule_off', 'no_recipients', 'cooldown', 'capped', 'no_open_alert', 'not_alertable'] as const;
export type AlertDecision = (typeof ALERT_DECISIONS)[number];

export const MAIL_KINDS = ['opened', 'resolved', 'test', 'verify'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

export const RECIPIENT_STATUSES = ['pending', 'verified', 'muted'] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];

const EMAIL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Strict, lowercase address or null. Rejects control chars/whitespace/quotes/angle brackets/commas (header injection,
 * multiple recipients), > 254 chars, local part > 64. Accepts the common subset only (no quoted locals, no IP literals).
 */
export function normalizeEmail(input: string): string | null {
  const e = input.trim().toLowerCase();
  if (e.length > 254) return null;
  const at = e.lastIndexOf('@');
  if (at < 1 || at > 64) return null;
  return EMAIL_RE.test(e) ? e : null;
}

// ---- signed tokens (verify / mute) -----------------------------------------------------------------------
// token = <recipient uuid>.<base64url(HMAC-SHA256(secret, purpose|id[|nonce]))>. Stateless for mute; verify binds to a
// per-recipient random nonce (rotated on use / resend) → single-use, revocable, and useless without the server secret.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))));
}

export const signVerifyToken = async (secret: string, recipientId: string, nonce: string): Promise<string> =>
  `${recipientId}.${await hmac(secret, `verify|${recipientId}|${nonce}`)}`;

export const signMuteToken = async (secret: string, recipientId: string): Promise<string> =>
  `${recipientId}.${await hmac(secret, `mute|${recipientId}`)}`;

/** Shape only (no secret learned). */
export function parseAlertToken(token: string): { recipientId: string; sig: string } | null {
  if (token.length > 100) return null;
  const dot = token.indexOf('.');
  if (dot !== 36) return null;
  const recipientId = token.slice(0, 36);
  const sig = token.slice(37);
  return UUID_RE.test(recipientId) && SIG_RE.test(sig) ? { recipientId, sig } : null;
}

/** Constant-time string equality (length is public here: fixed-size signatures). */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function verifyMuteToken(secret: string, token: string): Promise<string | null> {
  const p = parseAlertToken(token);
  if (!p) return null;
  return constantTimeEqual(await signMuteToken(secret, p.recipientId), token) ? p.recipientId : null;
}

/** Fresh random nonce (256 bit, hex). */
export function newNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
}
