import {
  createMonitor, deleteMonitor, getMonitor, listMonitorChecks, listMonitors, runMonitorNow, updateMonitor, withUserTx,
  type MonitorCheckView, type MonitorConfig, type MonitorPatch, type MonitorRecord, type Pool,
} from '@signal/db';
import {
  assertionsSchema, corsSpecSchema, DEFAULT_EXPECTED_STATUS, ENV_KINDS, expectedStatusSchema, MONITOR_LIMITS, PermanentError, scrubText, validateTargetUrl,
  type Clock, type Config,
} from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { decodeCursor, pageOf, pageQuery, parseListQuery, windowOf } from '../page';
import { RateLimiter } from '../rate-limit';

// Dashboard side of API monitors (JWT + project ownership via the choke point). Bodies are .strict(): project,
// environment, state and schedule fields can never be mass-assigned. The URL is validated statically here (scheme,
// userinfo, port, name/IP deny list); names that RESOLVE to private space are caught by safeFetch on every run.
// No customer headers or secrets are accepted (MVP): nothing to store, nothing to leak.

const threshold = z.number().int().min(1).max(MONITOR_LIMITS.thresholdMax);
const baseFields = {
  name: z.string().trim().min(1).max(MONITOR_LIMITS.nameMax),
  url: z.string().max(MONITOR_LIMITS.urlMax),
  intervalSeconds: z.number().int().max(86_400),
  timeoutMs: z.number().int().min(100),
  expectedStatus: expectedStatusSchema,
  latencyThresholdMs: z.number().int().min(1).max(MONITOR_LIMITS.latencyMax).nullable(),
  assertions: assertionsSchema,
  /** Makes this a CORS check (P3.6) instead of a health check. */
  cors: corsSpecSchema,
  failThreshold: threshold,
  recoverThreshold: threshold,
  enabled: z.boolean(),
};
export const createBody = z.object({
  name: baseFields.name, url: baseFields.url, intervalSeconds: baseFields.intervalSeconds.optional(), timeoutMs: baseFields.timeoutMs.optional(),
  expectedStatus: baseFields.expectedStatus.optional(), latencyThresholdMs: baseFields.latencyThresholdMs.optional(), assertions: baseFields.assertions.optional(),
  failThreshold: baseFields.failThreshold.optional(), recoverThreshold: baseFields.recoverThreshold.optional(), enabled: baseFields.enabled.optional(),
  cors: baseFields.cors.optional(),
}).strict();
export const patchBody = z.object({
  name: baseFields.name.optional(), url: baseFields.url.optional(), intervalSeconds: baseFields.intervalSeconds.optional(), timeoutMs: baseFields.timeoutMs.optional(),
  expectedStatus: baseFields.expectedStatus.optional(), latencyThresholdMs: baseFields.latencyThresholdMs.optional(), assertions: baseFields.assertions.optional(),
  failThreshold: baseFields.failThreshold.optional(), recoverThreshold: baseFields.recoverThreshold.optional(), enabled: baseFields.enabled.optional(),
  cors: baseFields.cors.optional(),
}).strict().refine((b) => Object.keys(b).length > 0);
export const checksQuery = z.object({ ...pageQuery }).strict();
const pathParams = z.object({ env: z.enum(ENV_KINDS).optional(), monitorId: z.uuid().optional() });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

/** Output shape: no lease/internal columns. Stored strings (name, url, assertion actuals) are UNTRUSTED: render as text. */
function view(m: MonitorRecord): Record<string, unknown> {
  return {
    id: m.id, env: m.env, name: m.name, url: m.url, intervalSeconds: m.intervalSeconds, timeoutMs: m.timeoutMs, expectedStatus: m.expectedStatus,
    latencyThresholdMs: m.latencyThresholdMs, assertions: m.assertions, failThreshold: m.failThreshold, recoverThreshold: m.recoverThreshold,
    ...(m.cors === undefined ? {} : { cors: m.cors }), enabled: m.enabled, state: m.state, lastCheckedAt: m.lastCheckedAt, lastClass: m.lastClass, lastStatus: m.lastStatus, lastMs: m.lastMs,
    lastErrorCode: m.lastErrorCode, nextRunAt: m.nextRunAt, createdAt: m.createdAt, updatedAt: m.updatedAt,
  };
}

/**
 * One recorded run. `class` pass|fail|blocked_target|internal_error: the last two are OUR side (never alerted, I11).
 * Assertion `actual` text comes from the monitored URL: UNTRUSTED, scrubbed + capped here, rendered as text by the UI.
 */
function checkView(c: MonitorCheckView): Record<string, unknown> {
  const assertions: Record<string, unknown>[] = [];
  if (Array.isArray(c.assertions)) {
    for (const a of c.assertions.slice(0, MONITOR_LIMITS.assertionsMax)) {
      const o = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>;
      if (typeof o.i !== 'number' || typeof o.ok !== 'boolean') continue;
      assertions.push({ i: o.i, ok: o.ok, ...(typeof o.actual === 'string' ? { actual: scrubText(o.actual, 200) } : {}) });
    }
  }
  return {
    id: c.id, checkedAt: c.checkedAt, class: c.class, status: c.status, ms: c.ms, errorCode: c.errorCode === null ? null : scrubText(c.errorCode, 64),
    bytes: c.bytes, assertions, transition: c.transition,
  };
}

export function monitorRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const limiter = new RateLimiter(config.rateLimitMonitorPerMinute, 60_000, config.rateLimitMaxKeys, clock);
  const limited = (userId: string): void => {
    const r = limiter.hit(userId);
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };
  const ids = (input: unknown): z.infer<typeof pathParams> => {
    const r = pathParams.safeParse(input);
    if (!r.success) throw new PermanentError('not_found'); // bad id/env in the path = no such resource
    return r.data;
  };
  const target = (url: string): { href: string; host: string } => {
    const v = validateTargetUrl(url, { allowedPorts: config.monitorAllowedPorts, allowPrivate: config.allowPrivateTargets });
    if (!v.ok) throw new PermanentError('invalid_request'); // one answer for every reason: no oracle on the deny list
    return { href: v.url.href, host: v.hostname };
  };
  const checkLimits = (b: { intervalSeconds?: number | undefined; timeoutMs?: number | undefined }): void => {
    if (b.intervalSeconds !== undefined && b.intervalSeconds < config.monitorMinIntervalS) throw new PermanentError('invalid_request');
    if (b.timeoutMs !== undefined && b.timeoutMs > config.monitorMaxTimeoutMs) throw new PermanentError('invalid_request');
  };

  scope.get('/v1/projects/:projectId/environments/:env/monitors', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { env } = ids(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    const window = windowOf(parseListQuery(req.query));
    return pageOf(await withUserTx(pool, authOf(req).userId, (tx) => listMonitors(tx, projectOf(req).id, env, window)), view);
  });

  scope.post('/v1/projects/:projectId/environments/:env/monitors', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const { env } = ids(req.params);
    if (env === undefined) throw new PermanentError('not_found');
    const b = parse(createBody, req.body);
    checkLimits(b);
    const t = target(b.url);
    const cfg: MonitorConfig = {
      name: b.name, url: t.href, host: t.host, intervalSeconds: b.intervalSeconds ?? Math.max(config.monitorMinIntervalS, 300),
      timeoutMs: b.timeoutMs ?? config.monitorDefaultTimeoutMs, expectedStatus: b.expectedStatus ?? [...DEFAULT_EXPECTED_STATUS],
      latencyThresholdMs: b.latencyThresholdMs ?? null, assertions: b.assertions ?? [], failThreshold: b.failThreshold ?? 2,
      recoverThreshold: b.recoverThreshold ?? 2, enabled: b.enabled ?? true, cors: b.cors,
    };
    const m = await withUserTx(pool, userId, (tx) => createMonitor(tx, {
      projectId: projectOf(req).id, env, config: cfg, maxMonitors: config.monitorsPerProject, now: clock.now(), requestId: req.id,
    }));
    return reply.status(201).send(view(m));
  });

  scope.get('/v1/projects/:projectId/monitors/:monitorId', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { monitorId } = ids(req.params);
    if (monitorId === undefined) throw new PermanentError('not_found');
    return view(await withUserTx(pool, authOf(req).userId, (tx) => getMonitor(tx, projectOf(req).id, monitorId)));
  });

  // History of one monitor, newest first, keyset-paged. Another project's monitor id (even the same user's) → 404.
  scope.get('/v1/projects/:projectId/monitors/:monitorId/checks', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { monitorId } = ids(req.params);
    if (monitorId === undefined) throw new PermanentError('not_found');
    const q = parse(checksQuery, req.query);
    const page = await withUserTx(pool, authOf(req).userId, (tx) =>
      listMonitorChecks(tx, { projectId: projectOf(req).id, monitorId, after: q.cursor === undefined ? undefined : decodeCursor(q.cursor), limit: q.limit }),
    );
    return pageOf(page, checkView);
  });

  // 202: only scheduled here. The monitor process fetches; poll /checks for the result.
  scope.post('/v1/projects/:projectId/monitors/:monitorId/run', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const { monitorId } = ids(req.params);
    if (monitorId === undefined) throw new PermanentError('not_found');
    const m = await withUserTx(pool, userId, (tx) =>
      runMonitorNow(tx, { projectId: projectOf(req).id, id: monitorId, now: clock.now(), minGapSeconds: config.monitorMinIntervalS }),
    );
    return reply.status(202).send(view(m));
  });

  scope.patch('/v1/projects/:projectId/monitors/:monitorId', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { userId } = authOf(req);
    limited(userId);
    const { monitorId } = ids(req.params);
    if (monitorId === undefined) throw new PermanentError('not_found');
    const b = parse(patchBody, req.body);
    checkLimits(b);
    const patch: MonitorPatch = {};
    if (b.name !== undefined) patch.name = b.name;
    if (b.url !== undefined) {
      const t = target(b.url);
      patch.url = t.href;
      patch.host = t.host;
    }
    if (b.intervalSeconds !== undefined) patch.intervalSeconds = b.intervalSeconds;
    if (b.timeoutMs !== undefined) patch.timeoutMs = b.timeoutMs;
    if (b.expectedStatus !== undefined) patch.expectedStatus = b.expectedStatus;
    if (b.latencyThresholdMs !== undefined) patch.latencyThresholdMs = b.latencyThresholdMs;
    if (b.assertions !== undefined) patch.assertions = b.assertions;
    if (b.failThreshold !== undefined) patch.failThreshold = b.failThreshold;
    if (b.recoverThreshold !== undefined) patch.recoverThreshold = b.recoverThreshold;
    if (b.enabled !== undefined) patch.enabled = b.enabled;
    if (b.cors !== undefined) patch.cors = b.cors;
    return view(await withUserTx(pool, userId, (tx) => updateMonitor(tx, { projectId: projectOf(req).id, id: monitorId, patch, now: clock.now(), requestId: req.id })));
  });

  scope.delete('/v1/projects/:projectId/monitors/:monitorId', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { userId } = authOf(req);
    limited(userId);
    const { monitorId } = ids(req.params);
    if (monitorId === undefined) throw new PermanentError('not_found');
    await withUserTx(pool, userId, (tx) => deleteMonitor(tx, { projectId: projectOf(req).id, id: monitorId, now: clock.now(), requestId: req.id }));
    return reply.status(204).send();
  });
}
