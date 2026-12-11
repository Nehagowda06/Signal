import {
  applySuppression, completeVerification, getVerifyState, muteRecipient, withRecipientTx, type Pool,
} from '@signal/db';
import {
  constantTimeEqual, normalizeEmail, parseAlertToken, PermanentError, signVerifyToken, TransientError, verifyMuteToken,
  type Clock, type Config,
} from '@signal/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RateLimiter } from '../rate-limit';
import { verifySvix } from '../webhooks/svix';

// PUBLIC (no login) endpoints: signed-token links from our emails + OUR inbound provider webhook.
//  - GET never changes state (mail scanners pre-fetch links); the page's button POSTs. POST also accepts the
//    RFC 8058 one-click body from mail clients (List-Unsubscribe=One-Click).
//  - Token → recipient ctx (RLS: exactly that row). Invalid / expired / reused / unknown all look the same.
//  - Per-IP rate limit on everything here. Fail closed (503) when the secret is not configured.

export const tokenQuery = z.object({ token: z.string().max(100) });
const CSP = "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function page(reply: FastifyReply, status: number, title: string, message: string, button?: string): FastifyReply {
  // Static text only: nothing from the request or the database is ever interpolated into these pages.
  const form = button === undefined ? '' : `<form method="post" action=""><button type="submit">${button}</button></form>`;
  return reply.status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', CSP)
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><main><h1>${title}</h1><p>${message}</p>${form}</main></body></html>`);
}

const INVALID = (reply: FastifyReply): FastifyReply => page(reply, 400, 'Link not valid', 'This link is invalid or has expired.');

function tokenOf(req: FastifyRequest): string | null {
  const q = tokenQuery.safeParse(req.query);
  return q.success ? q.data.token : null;
}

/** Shape-valid token present (no secret, no DB): lets GET refuse junk without learning anything. */
const wellFormed = (req: FastifyRequest): boolean => {
  const t = tokenOf(req);
  return t !== null && parseAlertToken(t) !== null;
};

export const webhookEvent = z.object({
  type: z.string().max(100),
  data: z.object({
    to: z.array(z.string().max(320)).max(50).default([]),
    bounce: z.object({ type: z.string().max(40).optional() }).optional(),
  }),
});

export function alertLinkRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const byIp = new RateLimiter(config.rateLimitPublicPerMinute, 60_000, config.rateLimitMaxKeys, clock);
  const secret = (): string => {
    if (config.alertTokenSecret === null) throw new TransientError('not_ready');
    return config.alertTokenSecret;
  };

  scope.addHook('onRequest', (req, _reply, done) => {
    const r = byIp.hit(req.ip);
    done(r.allowed ? undefined : new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds }));
  });
  // Mail clients POST `List-Unsubscribe=One-Click` as a form: accept and ignore the body (token is in the URL).
  scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_req, _body, done) => { done(null, undefined); });

  scope.get('/v1/alerts/verify', { config: { authz: 'public' } }, (req, reply) => {
    secret();
    return !wellFormed(req) ? INVALID(reply) : page(reply, 200, 'Confirm email address', 'Confirm that this address may receive alert emails.', 'Confirm');
  });

  scope.post('/v1/alerts/verify', { config: { authz: 'public' } }, async (req, reply) => {
    const key = secret();
    const token = tokenOf(req);
    const parsed = token === null ? null : parseAlertToken(token);
    if (token === null || parsed === null) return INVALID(reply);
    const ok = await withRecipientTx(pool, parsed.recipientId, async (tx) => {
      const st = await getVerifyState(tx);
      // Always compute the HMAC (same work whether or not the recipient exists).
      const expected = await signVerifyToken(key, parsed.recipientId, st?.nonce ?? '0'.repeat(64));
      if (!st || st.status !== 'pending' || !constantTimeEqual(expected, token)) return false;
      return completeVerification(tx, st.nonce, clock.now());
    });
    return ok ? page(reply, 200, 'Email confirmed', 'This address will now receive alert emails. You can close this page.') : INVALID(reply);
  });

  scope.get('/v1/alerts/mute', { config: { authz: 'public' } }, (req, reply) => {
    secret();
    return !wellFormed(req) ? INVALID(reply) : page(reply, 200, 'Stop alert emails', 'Stop alert emails to this address?', 'Stop emails');
  });

  scope.post('/v1/alerts/mute', { config: { authz: 'public' } }, async (req, reply) => {
    const key = secret();
    const token = tokenOf(req);
    const recipientId = token === null ? null : await verifyMuteToken(key, token);
    if (recipientId === null) return INVALID(reply);
    await withRecipientTx(pool, recipientId, (tx) => muteRecipient(tx, clock.now()));
    // Same answer whether the address was verified, already muted or never confirmed: nothing to learn here.
    return page(reply, 200, 'Emails stopped', 'This address will not receive alert emails. You can close this page.');
  });
}

/** Provider events (Resend → Svix signatures). Own scope: raw body is needed to verify. */
export function emailWebhookRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const byIp = new RateLimiter(config.rateLimitPublicPerMinute, 60_000, config.rateLimitMaxKeys, clock);

  scope.addHook('onRequest', (req, _reply, done) => {
    const r = byIp.hit(req.ip);
    done(r.allowed ? undefined : new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds }));
  });
  scope.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: config.bodyLimitBytes }, (_req, body, done) => { done(null, body); });

  scope.post('/v1/webhooks/email', { config: { authz: 'public' } }, async (req, reply) => {
    if (config.emailWebhookSecret === null) throw new TransientError('not_ready'); // fail closed
    const h = req.headers;
    const one = (v: string | string[] | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
    const raw = typeof req.body === 'string' ? req.body : '';
    const now = clock.now();
    const id = one(h['svix-id']);
    const valid = verifySvix({
      secret: config.emailWebhookSecret, id, timestamp: one(h['svix-timestamp']), signature: one(h['svix-signature']), body: raw,
      nowMs: now.getTime(), toleranceMs: config.emailWebhookToleranceSeconds * 1000,
    });
    if (!valid || id === undefined) throw new PermanentError('unauthenticated'); // one answer for every failure
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new PermanentError('invalid_request');
    }
    const ev = webhookEvent.safeParse(json);
    if (!ev.success) throw new PermanentError('invalid_request');
    // Hard bounce or spam complaint → suppress. Soft/temporary bounces and every other event: ignored (acknowledged).
    const reason = ev.data.type === 'email.bounced' && ev.data.data.bounce?.type?.toLowerCase() === 'permanent'
      ? 'bounce'
      : ev.data.type === 'email.complained' ? 'complaint' : null;
    if (reason === null) return reply.status(200).send({ ok: true, ignored: true });
    const emails = ev.data.data.to.map(normalizeEmail).filter((e): e is string => e !== null);
    const result = await applySuppression(pool, { provider: 'resend', eventId: id, emails, reason, now });
    return reply.status(200).send({ ok: true, replayed: result === 'replayed' });
  });
}
