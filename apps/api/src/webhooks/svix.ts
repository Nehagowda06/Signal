import { createHmac, timingSafeEqual } from 'node:crypto';

// Svix-style webhook signature (used by Resend): HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, key = base64 part of
// `whsec_<base64>`, header `svix-signature: v1,<b64> v1,<b64>` (space separated, several during rotation).
// Mandatory for OUR inbound webhooks: constant-time compare, timestamp tolerance (replay window), id for replay guard.

const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const TS_RE = /^\d{1,12}$/;
const MAX_SIGNATURES = 8;

export interface SvixInput {
  secret: string;
  id: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
  /** EXACT raw request body (re-serialized JSON would not verify). */
  body: string;
  nowMs: number;
  toleranceMs: number;
}

export function verifySvix(i: SvixInput): boolean {
  if (i.id === undefined || i.timestamp === undefined || i.signature === undefined) return false;
  if (!ID_RE.test(i.id) || !TS_RE.test(i.timestamp) || i.signature.length > 1024) return false;
  if (Math.abs(i.nowMs - Number(i.timestamp) * 1000) > i.toleranceMs) return false;
  const raw = i.secret.startsWith('whsec_') ? i.secret.slice(6) : i.secret;
  const key = Buffer.from(raw, 'base64');
  if (key.length === 0) return false;
  const expected = createHmac('sha256', key).update(`${i.id}.${i.timestamp}.${i.body}`).digest();
  let ok = false;
  for (const part of i.signature.split(' ').slice(0, MAX_SIGNATURES)) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || sig === undefined) continue;
    const given = Buffer.from(sig, 'base64');
    // Evaluate every candidate (no early exit on the match position).
    if (given.length === expected.length && timingSafeEqual(given, expected)) ok = true;
  }
  return ok;
}
