import { safeId, safeSeconds, safeType } from './util';
import type { EventMeta } from './types';

/**
 * Identity of a verified Resend webhook event (P2.7). Resend delivers through Svix: the event id is the `svix-id` header, the
 * payload (`resend.webhooks.verify(...)` result) has `type`, `created_at` and `data.email_id` but no id of its own.
 * Use as the `event` option of `ctx.verify`, with the id you already read for verification:
 *   ctx.verify(() => resend.webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret }), { event: (e) => resendEvent(id, e) })
 * Only called with the VERIFIED result, so the header value is trusted only after verification (I5). Reads nothing else from the
 * payload (no recipient, subject, tags). Resend has no live/test flag in the payload: `livemode` stays unknown.
 */
export function resendEvent(svixId: string | null | undefined, verified: unknown): EventMeta | undefined {
  if (typeof verified !== 'object' || verified === null) return undefined;
  const e = verified as { type?: unknown; created_at?: unknown; data?: { email_id?: unknown } | null };
  const meta: EventMeta = {};
  const id = safeId(svixId ?? undefined);
  const type = safeType(e.type);
  if (id !== undefined) meta.event_id = id;
  if (type !== undefined) meta.event_type = type;
  const emailId = safeId(e.data?.email_id);
  if (emailId !== undefined) {
    meta.object_type = 'email';
    meta.object_id = emailId;
  }
  if (typeof e.created_at === 'string') {
    const ms = Date.parse(e.created_at);
    const secs = Number.isFinite(ms) ? safeSeconds(Math.floor(ms / 1000)) : undefined;
    if (secs !== undefined) meta.provider_created = secs;
  }
  return meta;
}
