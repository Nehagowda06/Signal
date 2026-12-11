import { deleteStepRule, listStepRules, putStepRule, withUserTx, type Pool, type StepRuleRecord } from '@signal/db';
import {
  ENV_KINDS, PermanentError, PROVIDER_RE, STEP_RULE_EVENT_TYPE_RE, STEP_RULE_LIMITS, STEP_RULE_STEP_RE, type Clock, type Config,
} from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { RateLimiter } from '../rate-limit';

// Expected-step rules (P2.4), dashboard side (JWT + project ownership via the choke point). The body is .strict(): project,
// environment, source and timestamps can never be mass-assigned. Rules are advice about YOUR handler's steps: no secrets, no payloads.
// POST creates or replaces the rule of (provider, event type). To keep a rule OFF, put it with enabled=false: deleting it restores
// the default (a starter step name seen again adds an `auto` rule).

const stepName = z.string().regex(STEP_RULE_STEP_RE);
export const putBody = z.object({
  provider: z.string().regex(PROVIDER_RE),
  eventType: z.string().regex(STEP_RULE_EVENT_TYPE_RE),
  steps: z.array(stepName).max(STEP_RULE_LIMITS.stepsMax).optional(),
  anyOf: z.array(stepName).max(STEP_RULE_LIMITS.stepsMax).optional(),
  enabled: z.boolean().optional(),
}).strict().refine((b) => (b.steps?.length ?? 0) + (b.anyOf?.length ?? 0) >= 1);
const pathParams = z.object({ env: z.enum(ENV_KINDS).optional(), ruleId: z.uuid().optional() });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

const view = (r: StepRuleRecord): Record<string, unknown> => ({
  id: r.id, env: r.env, provider: r.provider, eventType: r.eventType, steps: r.steps, anyOf: r.anyOf, enabled: r.enabled, source: r.source,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

/** Same names once, in the given order (the rule is a set; a repeat adds nothing). */
const unique = (names: readonly string[] | undefined): string[] => [...new Set(names ?? [])];

export function stepRuleRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const limiter = new RateLimiter(config.rateLimitStepRulePerMinute, 60_000, config.rateLimitMaxKeys, clock);
  const limited = (userId: string): void => {
    const r = limiter.hit(userId);
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };
  const ids = (input: unknown): z.infer<typeof pathParams> => {
    const r = pathParams.safeParse(input);
    if (!r.success) throw new PermanentError('not_found'); // bad id/env in the path = no such resource
    return r.data;
  };

  scope.get('/v1/projects/:projectId/environments/:env/step-rules', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { env } = ids(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    const items = await withUserTx(pool, authOf(req).userId, (tx) => listStepRules(tx, projectOf(req).id, env));
    return { items: items.map(view) };
  });

  scope.post('/v1/projects/:projectId/environments/:env/step-rules', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { userId } = authOf(req);
    limited(userId);
    const { env } = ids(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    const b = parse(putBody, req.body);
    const rule = await withUserTx(pool, userId, (tx) => putStepRule(tx, {
      projectId: projectOf(req).id, env, provider: b.provider, eventType: b.eventType, steps: unique(b.steps), anyOf: unique(b.anyOf),
      enabled: b.enabled ?? true, maxRules: STEP_RULE_LIMITS.rulesPerEnvironment, now: clock.now(), requestId: req.id,
    }));
    return view(rule);
  });

  scope.delete('/v1/projects/:projectId/step-rules/:ruleId', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const { ruleId } = ids(req.params);
    if (ruleId === undefined) throw new PermanentError('not_found');
    await withUserTx(pool, userId, (tx) => deleteStepRule(tx, { projectId: projectOf(req).id, id: ruleId, requestId: req.id }));
    return reply.status(204).send();
  });
}
