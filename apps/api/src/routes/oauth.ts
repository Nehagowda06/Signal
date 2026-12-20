import { deleteOauthConfig, getOauthConfig, putOauthConfig, withUserTx, type OauthRecord, type Pool } from '@signal/db';
import { ENV_KINDS, evaluateOauth, oauthSpecSchema, PermanentError, type Clock, type Config, type EnvKind } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { RateLimiter } from '../rate-limit';

// Declared sign-in redirect settings (P3.7), dashboard side (JWT + project ownership via the choke point). The body is .strict().
// The answer is a comparison of what was typed here, never a check of the provider.

const pathParams = z.object({ env: z.enum(ENV_KINDS) });

function view(env: EnvKind, r: OauthRecord | null): Record<string, unknown> {
  if (r === null) return { config: null, result: null };
  const config = { appOrigin: r.appOrigin, redirectUris: r.redirectUris, ...(r.callbackPath === undefined ? {} : { callbackPath: r.callbackPath }) };
  return { config: { ...config, updatedAt: r.updatedAt }, result: evaluateOauth(config, env) };
}

export function oauthRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const limiter = new RateLimiter(config.rateLimitStepRulePerMinute, 60_000, config.rateLimitMaxKeys, clock); // settings writes: same budget as step rules
  const limited = (userId: string): void => {
    const r = limiter.hit(userId);
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };
  const envOf = (input: unknown): EnvKind => {
    const r = pathParams.safeParse(input);
    if (!r.success) throw new PermanentError('not_found');
    return r.data.env;
  };
  const path = '/v1/projects/:projectId/environments/:env/oauth-config';

  scope.get(path, { config: { authz: 'dashboard:project' } }, async (req) => {
    const env = envOf(req.params);
    return view(env, await withUserTx(pool, authOf(req).userId, (tx) => getOauthConfig(tx, { projectId: projectOf(req).id, env })));
  });

  scope.put(path, { config: { authz: 'dashboard:project' } }, async (req) => {
    const { userId } = authOf(req);
    limited(userId);
    const env = envOf(req.params);
    const body = oauthSpecSchema.safeParse(req.body);
    if (!body.success) throw new PermanentError('invalid_request');
    return view(env, await withUserTx(pool, userId, (tx) => putOauthConfig(tx, { projectId: projectOf(req).id, env, spec: body.data, now: clock.now() })));
  });

  scope.delete(path, { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const env = envOf(req.params);
    await withUserTx(pool, userId, (tx) => deleteOauthConfig(tx, { projectId: projectOf(req).id, env, now: clock.now() }));
    return reply.status(204).send();
  });
}
