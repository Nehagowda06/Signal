import { ensureUser, type Pool } from '@signal/db';
import { PermanentError, type Clock, type Config } from '@signal/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { RateLimiter } from '../rate-limit';
import type { VerifiedUser } from './verifier';

export interface DashboardAuthDeps {
  config: Config;
  pool: Pool;
  clock: Clock;
  verify: (token: string) => Promise<VerifiedUser>;
}

export interface AuthContext {
  userId: string;
  email: string | null;
}

const MAX_AUTH_HEADER = 8192;
const BEARER_RE = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;
const authContexts = new WeakMap<FastifyRequest, AuthContext>();

/** Handler accessor: throws if route is not under dashboard auth (authn ≠ authz: ownership checked per resource). */
export function authOf(req: FastifyRequest): AuthContext {
  const a = authContexts.get(req);
  if (!a) throw new PermanentError('unauthenticated');
  return a;
}

/**
 * Dashboard auth scope: Supabase JWT ONLY (API keys never work here; ingest has its own key auth).
 * Order: IP rate limit → parse → verify → user rate limit → map/create user. Fails closed.
 * Registers hook on the passed (encapsulated) scope only.
 */
export function addDashboardAuth(scope: FastifyInstance, deps: DashboardAuthDeps): void {
  const { config, pool, clock, verify } = deps;
  const minute = 60_000;
  const byIp = new RateLimiter(config.rateLimitIpPerMinute, minute, config.rateLimitMaxKeys, clock);
  const byUser = new RateLimiter(config.rateLimitUserPerMinute, minute, config.rateLimitMaxKeys, clock);

  const limited = (r: { allowed: boolean; retryAfterSeconds: number }): void => {
    if (!r.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: r.retryAfterSeconds });
  };

  scope.addHook('onRequest', async (req) => {
    limited(byIp.hit(req.ip));

    const header = req.headers.authorization;
    if (typeof header !== 'string' || header.length > MAX_AUTH_HEADER) throw new PermanentError('unauthenticated');
    const token = BEARER_RE.exec(header)?.[1];
    if (token === undefined) throw new PermanentError('unauthenticated');

    let user: VerifiedUser;
    try {
      user = await verify(token);
    } catch (err) {
      // Reason stays in logs (code only), never in the client body.
      req.log.warn({ code: (err as { code?: unknown }).code, reason: (err as { cause?: { code?: unknown } }).cause?.code }, 'auth rejected');
      throw err;
    }
    limited(byUser.hit(user.id));

    const record = await ensureUser(pool, { userId: user.id, email: user.email, requestId: req.id });
    // A token can outlive its account by up to its expiry: a deleted account gets nothing, and is not re-created.
    if (record.deleted) throw new PermanentError('unauthenticated');
    authContexts.set(req, { userId: record.id, email: record.email });
  });
}
