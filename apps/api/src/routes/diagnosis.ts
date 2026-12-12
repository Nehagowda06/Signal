import { deleteProbe, getProbe, loadDiagnosisFacts, putProbe, runProbeNow, withUserTx, type Pool, type ProbeView } from '@signal/db';
import { classifyProbe, diagnose, ENV_KINDS, MONITOR_LIMITS, PermanentError, validateTargetUrl, type Clock, type Config } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { RateLimiter } from '../rate-limit';

// "Webhook not triggering" diagnosis (P2.6), dashboard side (JWT + project ownership via the choke point). GET computes the answer
// from our own data on every call (nothing stored, so it can never be stale or contradict the events). The endpoint check is a
// monitor of kind endpoint_probe: ONE GET at the URL the user declares, fetched by the monitor process through safeFetch (never in
// the API), judged by nothing but "did it answer", never alerting. The URL is validated like a monitor URL; names that resolve to
// private space are caught by safeFetch on every run. The body is .strict(): nothing but `url` can be set.

export const probeBody = z.object({ url: z.string().max(MONITOR_LIMITS.urlMax) }).strict();
const pathParams = z.object({ env: z.enum(ENV_KINDS) });

/** Output shape. `url` is stored customer input: UNTRUSTED, render as text. The probe id is never exposed. */
export function probeView(p: ProbeView | null): Record<string, unknown> {
  return {
    configured: p !== null, url: p?.url ?? null, class: classifyProbe(p?.checked ?? null), status: p?.checked.status ?? null,
    checkedAt: p?.checked.checkedAt ?? null, nextRunAt: p?.nextRunAt ?? null,
  };
}

export function diagnosisRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const limiter = new RateLimiter(config.rateLimitMonitorPerMinute, 60_000, config.rateLimitMaxKeys, clock);
  const limited = (userId: string): void => {
    const r = limiter.hit(userId);
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };
  const envOf = (params: unknown) => {
    const r = pathParams.safeParse(params);
    if (!r.success) throw new PermanentError('not_found'); // a bad mode in the path = no such resource
    return r.data.env;
  };
  const base = '/v1/projects/:projectId/environments/:env/diagnosis';
  const auth = { config: { authz: 'dashboard:project' } } as const;

  scope.get(base, auth, async (req) => {
    const env = envOf(req.params);
    const now = clock.now();
    return withUserTx(pool, authOf(req).userId, async (tx) => {
      const projectId = projectOf(req).id;
      const facts = await loadDiagnosisFacts(tx, { projectId, env, now });
      return { generatedAt: now.toISOString(), ...diagnose(facts), probe: probeView(await getProbe(tx, { projectId, env })) };
    });
  });

  scope.put(`${base}/probe`, auth, async (req) => {
    const { userId } = authOf(req);
    limited(userId);
    const env = envOf(req.params);
    const b = probeBody.safeParse(req.body);
    if (!b.success) throw new PermanentError('invalid_request');
    const v = validateTargetUrl(b.data.url, { allowedPorts: config.monitorAllowedPorts, allowPrivate: config.allowPrivateTargets });
    if (!v.ok) throw new PermanentError('invalid_request'); // one answer for every reason: no oracle on the deny list
    const p = await withUserTx(pool, userId, (tx) => putProbe(tx, {
      projectId: projectOf(req).id, env, url: v.url.href, host: v.hostname, timeoutMs: config.monitorDefaultTimeoutMs,
      intervalSeconds: config.monitorMinIntervalS, now: clock.now(), requestId: req.id,
    }));
    return probeView(p);
  });

  // 202: only scheduled here; the monitor process fetches. Poll GET for the result.
  scope.post(`${base}/probe/run`, auth, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const env = envOf(req.params);
    const p = await withUserTx(pool, userId, (tx) =>
      runProbeNow(tx, { projectId: projectOf(req).id, env, now: clock.now(), minGapSeconds: config.monitorMinIntervalS }));
    return reply.status(202).send(probeView(p));
  });

  scope.delete(`${base}/probe`, auth, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const env = envOf(req.params);
    await withUserTx(pool, userId, (tx) => deleteProbe(tx, { projectId: projectOf(req).id, env, now: clock.now(), requestId: req.id }));
    return reply.status(204).send();
  });
}
