// Serverless entry: the platform writes X-Forwarded-For, so each visitor gets their own per-IP limit. No database is
// touched: a request with no key is refused before any query.
import type { Pool } from '@signal/db';
import { createLogger, parseConfig } from '@signal/shared';
import { describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';

const env = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321', RATE_LIMIT_INGEST_IP_PER_MINUTE: '2' };
const logger = createLogger({ level: 'silent', name: 'test' });
const PLATFORM = '127.0.0.1';
// Holds no connection: any query would fail the test with a 500.
const noDatabase: unknown = {};

const build = (platformProxy: boolean): App =>
  buildApp({ config: parseConfig(env), pool: noDatabase as Pool, logger, verifyToken: () => Promise.reject(new Error('unused')), platformProxy });

/** 401 = let through to the key check; 429 = over the limit. */
async function ping(app: App, forwardedFor: string): Promise<number> {
  const res = await app.inject({ method: 'POST', url: '/v1/ping', remoteAddress: PLATFORM, payload: {}, headers: { 'x-forwarded-for': forwardedFor } });
  return res.statusCode;
}

describe('client address behind the hosting platform', () => {
  it('one visitor cannot use up the limit of another', async () => {
    const app = build(true);
    expect([await ping(app, '203.0.113.1'), await ping(app, '203.0.113.1'), await ping(app, '203.0.113.1')]).toEqual([401, 401, 429]);
    expect(await ping(app, '203.0.113.2')).toBe(401);
  });

  it("believes only the platform's own hop: entries to its left change nothing", async () => {
    const app = build(true);
    const statuses = [];
    for (const forged of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) statuses.push(await ping(app, `${forged}, 203.0.113.9`));
    expect(statuses).toEqual([401, 401, 429]);
  });

  it('off (every other host): the header is ignored', async () => {
    const app = build(false);
    expect([await ping(app, '203.0.113.1'), await ping(app, '203.0.113.2'), await ping(app, '203.0.113.3')]).toEqual([401, 401, 429]);
  });
});
