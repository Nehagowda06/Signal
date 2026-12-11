import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig, systemClock } from '@signal/shared';
import { createRemoteJWKSet } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';

// Opt-in: real Supabase project (TEST project only). Skipped unless all four vars are set.
// SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_TEST_EMAIL, SUPABASE_TEST_PASSWORD
const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key, SUPABASE_TEST_EMAIL: email, SUPABASE_TEST_PASSWORD: password } = process.env;
const enabled = Boolean(url && key && email && password);

describe.skipIf(!enabled)('live Supabase JWT → /v1/me', () => {
  let db: TestDatabase;
  let app: App;
  let token: string;

  beforeAll(async () => {
    if (!url || !key || !email || !password) return;
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: key, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    token = ((await res.json()) as { access_token: string }).access_token;
    db = await createTestDatabase();
    const config = parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: url });
    const logger = createLogger({ level: 'silent', name: 'live' });
    const verifyToken = createTokenVerifier({
      issuer: config.authIssuer,
      audience: config.authAudience,
      clockSkewSeconds: config.authClockSkewSeconds,
      clock: systemClock,
      keys: createRemoteJWKSet(new URL(config.authJwksUrl), { timeoutDuration: config.authJwksTimeoutMs }),
    });
    app = buildApp({ config, pool: db.poolAs('api'), logger, verifyToken });
  });
  afterAll(async () => {
    await db.drop();
  });

  it('real access token accepted; user mapped; tampered token rejected', async () => {
    const ok = await app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${token}` } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ email: string }>().email).toBe(email);
    const [h, p, s] = token.split('.');
    const bad = await app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${h}.${p}.${s?.slice(0, -2)}xx` } });
    expect(bad.statusCode).toBe(401);
  });
});
