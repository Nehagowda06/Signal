import { randomUUID } from 'node:crypto';
import { checkReady, readHeartbeats, type Pool } from '@signal/db';
import { AppError, PermanentError, TransientError, systemClock, type Clock, type Config, type Logger } from '@signal/shared';
import fastify, { type FastifyRequest } from 'fastify';
import { addDashboardAuth } from './auth/plugin';
import { installAuthz } from './authz';
import { installCors } from './cors';
import type { VerifiedUser } from './auth/verifier';
import { alertLinkRoutes, emailWebhookRoutes } from './routes/alert-links';
import { alertRoutes } from './routes/alerts';
import { dashboardRoutes } from './routes/dashboard';
import { diagnosisRoutes } from './routes/diagnosis';
import { monitorRoutes } from './routes/monitors';
import { oauthRoutes } from './routes/oauth';
import { stepRuleRoutes } from './routes/step-rules';
import { ingestRoutes } from './routes/ingest';
import { internalRoutes } from './routes/internal';
import { createIngestMetrics } from './metrics';
import { meRoutes } from './routes/me';
import { projectRoutes } from './routes/projects';

export interface AppDeps {
  config: Config;
  pool: Pool;
  logger: Logger;
  /** Dashboard JWT verifier (token → verified user). */
  verifyToken: (token: string) => Promise<VerifiedUser>;
  clock?: Clock;
  /** True only behind a platform that itself writes X-Forwarded-For (Vercel). */
  platformProxy?: boolean;
}

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Client-supplied id accepted only if well-formed (log-injection safe); else generated.
function pickRequestId(req: { headers: Record<string, string | string[] | undefined> }): string {
  const h = req.headers['x-request-id'];
  return typeof h === 'string' && REQUEST_ID_RE.test(h) ? h : randomUUID();
}

function clientStatus(err: unknown): number | undefined {
  const s = (err as { statusCode?: unknown }).statusCode;
  return typeof s === 'number' && s >= 400 && s < 500 ? s : undefined;
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const status = clientStatus(err);
  if (status === 413) return new PermanentError('payload_too_large');
  if (status === 404) return new PermanentError('not_found');
  if (status === 429) return new PermanentError('rate_limited');
  if (status !== undefined) return new PermanentError('invalid_request');
  return new PermanentError('internal_error', { cause: err });
}

function createServer(config: Config, logger: Logger, platformProxy: boolean) {
  return fastify({
    loggerInstance: logger,
    genReqId: pickRequestId,
    bodyLimit: config.bodyLimitBytes,
    // Per-IP limits use req.ip. Behind a tunnel or proxy the peer is the proxy, so only the listed ones may name the client.
    // platformProxy (serverless entry only): the platform overwrites X-Forwarded-For, so exactly that one hop is believed.
    // A function, not the number 1: this Fastify version ignores a bare hop count.
    trustProxy: platformProxy ? (_peer: string, hop: number) => hop < 1 : config.trustedProxies.length > 0 ? [...config.trustedProxies] : false,
  });
}

export type App = ReturnType<typeof createServer>;

export function buildApp(deps: AppDeps): App {
  const { config, pool, logger, verifyToken } = deps;
  const clock = deps.clock ?? systemClock;
  const app = createServer(config, logger, deps.platformProxy === true);
  installAuthz(app, pool); // before any route: every route must declare config.authz

  app.addHook('onRequest', (req: FastifyRequest, reply, done) => {
    // This server answers JSON (the token-link pages set their own CSP): nothing may load, frame or sniff it.
    void reply
      .header('x-request-id', req.id)
      .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
      .header('strict-transport-security', 'max-age=31536000; includeSubDomains')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer');
    done();
  });
  installCors(app, config.dashboardOrigins);

  // Stable code only to client: no stack/SQL/host/path.
  app.setErrorHandler((err: unknown, req, reply) => {
    const appErr = toAppError(err);
    if (appErr.httpStatus >= 500) req.log.error({ err: appErr.cause ?? appErr, code: appErr.code }, 'request failed');
    else req.log.warn({ code: appErr.code }, 'request rejected');
    if (appErr.retryAfterSeconds !== undefined) void reply.header('retry-after', String(appErr.retryAfterSeconds));
    return reply.status(appErr.httpStatus).send({ error: { code: appErr.code, message: appErr.safeMessage, request_id: req.id } });
  });

  app.setNotFoundHandler((req, reply) =>
    reply.status(404).send({ error: { code: 'not_found', message: 'Not found', request_id: req.id } }),
  );

  // Liveness: process only.
  app.get('/healthz', { config: { authz: 'public' } }, () => ({ status: 'ok' }));

  // Readiness: DB reachable + migrations at head + the core worker not far behind on due jobs.
  app.get('/readyz', { config: { authz: 'public' } }, async (req) => {
    const r = await checkReady(pool);
    if (!r.ok) {
      req.log.warn({ reason: r.reason, err: r.error }, 'not ready');
      throw new TransientError('not_ready');
    }
    const core = (await readHeartbeats(pool)).find((h) => h.kind === 'core');
    const oldest = typeof core?.stats.oldestDueAt === 'string' ? Date.parse(core.stats.oldestDueAt) : null;
    if (oldest !== null && clock.now().getTime() - oldest > config.readyMaxJobLagMs) {
      req.log.warn({ reason: 'jobs_lagging' }, 'not ready');
      throw new TransientError('not_ready');
    }
    return { status: 'ready' };
  });

  const metrics = createIngestMetrics();
  // Ingest scope (API-key auth, own limits). Separate scope: a session never works here, a key never works below.
  app.register((scope, _opts, done) => {
    ingestRoutes(scope, { config, pool, clock, metrics });
    done();
  });

  const { metricsToken } = config;
  if (metricsToken !== null) {
    app.register((scope, _opts, done) => {
      internalRoutes(scope, { config, pool, clock, metrics, token: metricsToken });
      done();
    });
  }

  // Public token links (verify / mute) and OUR inbound email-provider webhook. Own scopes: no dashboard auth,
  // own parsers + per-IP limits. Every route still declares authz 'public' explicitly.
  app.register((scope, _opts, done) => {
    alertLinkRoutes(scope, { config, pool, clock });
    done();
  });
  app.register((scope, _opts, done) => {
    emailWebhookRoutes(scope, { config, pool, clock });
    done();
  });

  // Dashboard scope (JWT auth). Add all dashboard routes here.
  app.register((scope, _opts, done) => {
    addDashboardAuth(scope, { config, pool, clock, verify: verifyToken });
    meRoutes(scope, { pool });
    projectRoutes(scope, { config, pool, clock });
    alertRoutes(scope, { config, pool, clock });
    monitorRoutes(scope, { config, pool, clock });
    stepRuleRoutes(scope, { config, pool, clock });
    oauthRoutes(scope, { config, pool, clock });
    diagnosisRoutes(scope, { config, pool, clock });
    dashboardRoutes(scope, { config, pool, clock });
    done();
  });

  return app;
}
