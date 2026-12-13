// Per-IP limits behind a tunnel or proxy: only a listed proxy may say who the caller is.
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';

const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
const logger = createLogger({ level: 'silent', name: 'test' });
const PROXY = '127.0.0.1';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

/** Two requests a minute per address, so the third from one address is refused. */
function build(trusted?: string): App {
  const env = { ...baseEnv, RATE_LIMIT_INGEST_IP_PER_MINUTE: '2', ...(trusted === undefined ? {} : { TRUSTED_PROXIES: trusted }) };
  return buildApp({ config: parseConfig(env), pool: db.poolAs('api'), logger, verifyToken: () => Promise.reject(new Error('unused')) });
}

/** 401 = let through to the key check (no key sent); 429 = over the limit. */
async function ping(app: App, from: string, forwardedFor?: string): Promise<number> {
  const res = await app.inject({ method: 'POST', url: '/v1/ping', remoteAddress: from, payload: {}, headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor } });
  return res.statusCode;
}

describe('client address behind a proxy', () => {
  it('nothing trusted (default): the header is ignored, so changing it does not escape the limit', async () => {
    const app = build();
    expect([await ping(app, PROXY, '203.0.113.1'), await ping(app, PROXY, '203.0.113.2'), await ping(app, PROXY, '203.0.113.3')]).toEqual([401, 401, 429]);
  });

  it('through the trusted proxy each visitor has their own limit', async () => {
    const app = build(PROXY);
    expect([await ping(app, PROXY, '203.0.113.1'), await ping(app, PROXY, '203.0.113.1'), await ping(app, PROXY, '203.0.113.1')]).toEqual([401, 401, 429]);
    expect(await ping(app, PROXY, '203.0.113.2')).toBe(401);
  });

  it('entries the visitor wrote themselves (left of the one the proxy added) change nothing', async () => {
    const app = build(PROXY);
    const statuses = [];
    for (const forged of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) statuses.push(await ping(app, PROXY, `${forged}, 203.0.113.9`));
    expect(statuses).toEqual([401, 401, 429]);
  });

  it('a caller that is not the proxy cannot name an address', async () => {
    const app = build(PROXY);
    const direct = '192.0.2.50';
    expect([await ping(app, direct, '203.0.113.1'), await ping(app, direct, '203.0.113.2'), await ping(app, direct, '203.0.113.3')]).toEqual([401, 401, 429]);
  });

  it('accepts addresses and narrow ranges; refuses anything that would trust everyone', () => {
    expect(parseConfig(baseEnv).trustedProxies).toEqual([]);
    expect(parseConfig({ ...baseEnv, TRUSTED_PROXIES: ' 127.0.0.1, ::1 ,10.0.0.0/8' }).trustedProxies).toEqual(['127.0.0.1', '::1', '10.0.0.0/8']);
    for (const bad of ['0.0.0.0/0', '::/0', '10.0.0.0/4', 'true', 'loopback', '1', 'localhost']) {
      expect(() => parseConfig({ ...baseEnv, TRUSTED_PROXIES: bad }), bad).toThrow();
    }
  });
});
