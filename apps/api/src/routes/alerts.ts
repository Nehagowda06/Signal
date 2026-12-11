import {
  addRecipient, enqueueTestAlert, listRecipients, listRuleOverrides, listUndeliveredAlerts, removeRecipient, resendVerification, setRuleOverride, withUserTx,
  type Pool,
} from '@signal/db';
import { defaultAlertEnabled, ENV_KINDS, INCIDENT_KINDS, normalizeEmail, PermanentError, type Clock, type Config } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { decodeCursor, pageOf, pageQuery, parseListQuery, windowOf } from '../page';
import { RateLimiter } from '../rate-limit';

// Dashboard side of alerts (JWT + project ownership via the choke point). Bodies are .strict(): project/owner/status
// can never be mass-assigned. Recipient status changes ONLY through the signed-token links (DB trigger enforces it).

export const addBody = z.object({ email: z.string().max(254) }).strict();
export const ruleBody = z.object({ enabled: z.boolean() }).strict();
export const undeliveredQuery = z.object({ ...pageQuery }).strict();
const pathParams = z.object({
  env: z.enum(ENV_KINDS).optional(),
  kind: z.enum(INCIDENT_KINDS).optional(),
  recipientId: z.uuid().optional(),
});

function body<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

function params(input: unknown): z.infer<typeof pathParams> {
  const r = pathParams.safeParse(input);
  if (!r.success) throw new PermanentError('not_found'); // bad id/env/kind in path = no such resource
  return r.data;
}

export function alertRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const minute = 60_000;
  const recipientLimit = new RateLimiter(config.rateLimitRecipientPerMinute, minute, config.rateLimitMaxKeys, clock);
  const testLimit = new RateLimiter(config.rateLimitTestAlertPerMinute, minute, config.rateLimitMaxKeys, clock);
  const limited = (r: { allowed: boolean; retryAfterSeconds: number }): void => {
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };

  scope.get('/v1/projects/:projectId/alert-recipients', { config: { authz: 'dashboard:project' } }, async (req) => {
    const window = windowOf(parseListQuery(req.query));
    return pageOf(await withUserTx(pool, authOf(req).userId, (tx) => listRecipients(tx, projectOf(req).id, window)), (r) => r);
  });

  scope.post('/v1/projects/:projectId/alert-recipients', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(recipientLimit.hit(userId));
    const email = normalizeEmail(body(addBody, req.body).email);
    if (email === null) throw new PermanentError('invalid_request');
    const r = await withUserTx(pool, userId, (tx) => addRecipient(tx, {
      projectId: projectOf(req).id, email, maxRecipients: config.alertMaxRecipientsPerProject, ttlMs: config.alertVerifyTtlMs,
      maxVerifyPerDay: config.alertVerifyMaxPerDay, now: clock.now(), requestId: req.id,
    }));
    return reply.status(r.created ? 201 : 200).send(r.recipient);
  });

  scope.post('/v1/projects/:projectId/alert-recipients/:recipientId/resend', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(recipientLimit.hit(userId));
    const { recipientId } = params(req.params);
    if (recipientId === undefined) throw new PermanentError('not_found');
    const r = await withUserTx(pool, userId, (tx) => resendVerification(tx, {
      projectId: projectOf(req).id, recipientId, ttlMs: config.alertVerifyTtlMs, maxVerifyPerDay: config.alertVerifyMaxPerDay, now: clock.now(), requestId: req.id,
    }));
    return reply.status(202).send(r);
  });

  scope.delete('/v1/projects/:projectId/alert-recipients/:recipientId', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { recipientId } = params(req.params);
    if (recipientId === undefined) throw new PermanentError('not_found');
    await withUserTx(pool, authOf(req).userId, (tx) => removeRecipient(tx, { projectId: projectOf(req).id, recipientId, requestId: req.id }));
    return reply.status(204).send();
  });

  // Alerts that did not reach a recipient (both environments, each item labelled).
  scope.get('/v1/projects/:projectId/alerts/undelivered', { config: { authz: 'dashboard:project' } }, async (req) => {
    const q = undeliveredQuery.safeParse(req.query);
    if (!q.success) throw new PermanentError('invalid_request');
    const after = q.data.cursor === undefined ? undefined : decodeCursor(q.data.cursor);
    const result = await withUserTx(pool, authOf(req).userId, (tx) => listUndeliveredAlerts(tx, { projectId: projectOf(req).id, after, limit: q.data.limit }));
    return pageOf(result, (a) => a);
  });

  scope.get('/v1/projects/:projectId/environments/:env/alert-rules', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { env } = params(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    const overrides = await withUserTx(pool, authOf(req).userId, (tx) => listRuleOverrides(tx, projectOf(req).id, env));
    return {
      items: INCIDENT_KINDS.map((kind) => {
        const dflt = defaultAlertEnabled(env, kind);
        return { kind, enabled: overrides[kind] ?? dflt, default: dflt, overridden: overrides[kind] !== undefined };
      }),
    };
  });

  scope.put('/v1/projects/:projectId/environments/:env/alert-rules/:kind', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { env, kind } = params(req.params);
    if (env === undefined || kind === undefined) throw new PermanentError('not_found');
    const b = body(ruleBody, req.body);
    await withUserTx(pool, authOf(req).userId, (tx) => setRuleOverride(tx, { projectId: projectOf(req).id, env, kind, enabled: b.enabled, now: clock.now(), requestId: req.id }));
    return { kind, enabled: b.enabled, default: defaultAlertEnabled(env, kind), overridden: true };
  });

  // "Send test alert": rate-limited per user; needs ≥1 verified recipient. Skips rules/cooldown, NOT the send caps.
  scope.post('/v1/projects/:projectId/environments/:env/alerts/test', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(testLimit.hit(userId));
    const { env } = params(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    await withUserTx(pool, userId, (tx) => enqueueTestAlert(tx, { projectId: projectOf(req).id, env, now: clock.now(), requestId: req.id }));
    return reply.status(202).send({ queued: true });
  });
}
