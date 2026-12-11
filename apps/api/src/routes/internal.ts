// Operator endpoints (P1.10): counts and worker liveness. No tenant data. Registered only when METRICS_TOKEN is set
// (fail closed: without it these paths are 404 like any unknown path).
import { createHash, timingSafeEqual } from 'node:crypto';
import { readHeartbeats, type Pool } from '@signal/db';
import { PermanentError, type Clock, type Config } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { RateLimiter } from '../rate-limit';
import type { IngestMetrics } from '../metrics';

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();
const KINDS = ['core', 'monitor'] as const;

export function internalRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock; metrics: IngestMetrics; token: string }): void {
  const { config, pool, clock, metrics } = deps;
  const expected = digest(`Bearer ${deps.token}`);
  const byIp = new RateLimiter(config.rateLimitPublicPerMinute, 60_000, config.rateLimitMaxKeys, clock);

  scope.addHook('onRequest', (req, _reply, done) => {
    const limit = byIp.hit(req.ip);
    if (!limit.allowed) { done(new PermanentError('rate_limited', { retryAfterSeconds: limit.retryAfterSeconds })); return; }
    // Fixed-length digests → constant-time compare whatever was sent.
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) { done(new PermanentError('unauthenticated')); return; }
    done();
  });

  const workers = async () => {
    const now = clock.now().getTime();
    const beats = new Map((await readHeartbeats(pool)).map((h) => [h.kind, h]));
    return KINDS.map((kind) => {
      const h = beats.get(kind);
      const ageMs = h ? Math.max(0, now - h.beatAt.getTime()) : null;
      const oldest = typeof h?.stats.oldestDueAt === 'string' ? Date.parse(h.stats.oldestDueAt) : null;
      return {
        kind, alive: ageMs !== null && ageMs <= config.heartbeatStaleMs, ageMs,
        lagMs: oldest === null ? 0 : Math.max(0, now - oldest), stats: h?.stats ?? null,
      };
    });
  };

  // Counters are per API process since its start; worker figures are what each worker last reported.
  scope.get('/internal/metrics', { config: { authz: 'internal' } }, async () => ({ ingest: metrics.snapshot(), workers: await workers() }));

  // Dead-man check for an outside uptime monitor: 503 when a worker stopped beating (or never started).
  scope.get('/internal/health', { config: { authz: 'internal' } }, async (_req, reply) => {
    const list = await workers();
    const dead = list.filter((w) => !w.alive).map((w) => w.kind);
    return reply.status(dead.length === 0 ? 200 : 503).send({ status: dead.length === 0 ? 'ok' : 'stale', stale: dead });
  });
}
