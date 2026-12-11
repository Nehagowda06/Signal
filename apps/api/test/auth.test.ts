import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { errors } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
const lines: string[] = [];
const logger = createLogger({ level: 'info', name: 'test', destination: { write: (s: string) => void lines.push(s) } });

let db: TestDatabase;
let keys: Keys;
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
});
afterAll(async () => {
  await db.drop();
});

function build(env: Record<string, string> = {}, opts: { jwksDown?: boolean; clock?: FakeClock } = {}): { app: App; clock: FakeClock } {
  const clock = opts.clock ?? new FakeClock('2026-06-01T12:00:00Z');
  const verifyToken = createTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    clockSkewSeconds: 30,
    clock,
    keys: opts.jwksDown ? () => Promise.reject(new errors.JWKSTimeout()) : keys.resolver,
  });
  return { app: buildApp({ config: parseConfig({ ...baseEnv, ...env }), pool: db.poolAs('api'), logger, verifyToken, clock }), clock };
}

const bearer = (t: string): { authorization: string } => ({ authorization: `Bearer ${t}` });
const n = async (sql: string): Promise<number> => Number((await db.admin.query<{ n: string }>(sql)).rows[0]?.n);

describe('dashboard auth: valid', () => {
  it('maps sub → users row, writes exactly one first_seen audit, returns own identity', async () => {
    const { app, clock } = build();
    const sub = randomUUID();
    const t = await sign(clock, { key: keys.privateKey, claims: { sub, email: 'me@example.com' } });
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({ url: '/v1/me', headers: bearer(t) });
      expect([res.statusCode, res.json()]).toEqual([200, { id: sub, email: 'me@example.com' }]);
    }
    expect(await n(`SELECT count(*) n FROM users WHERE id = '${sub}'`)).toBe(1);
    expect(await n(`SELECT count(*) n FROM audit_log WHERE actor_user_id = '${sub}' AND action = 'user.first_seen'`)).toBe(1);
  });

  it('public routes need no auth', async () => {
    const { app } = build();
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).statusCode).toBe(200);
  });
});

describe('dashboard auth: rejected (identical 401, no DB write)', () => {
  it('missing / malformed / oversize / bad / expired / API-key → same body', async () => {
    const { app, clock } = build();
    const before = await n('SELECT count(*) n FROM users');
    const expired = await sign(clock, { key: keys.privateKey, exp: -3600 });
    const wrongIss = await sign(clock, { key: keys.privateKey, issuer: 'https://evil.example/auth/v1' });
    const anon = await sign(clock, { key: keys.privateKey, claims: { role: 'anon' } });
    const headers: (Record<string, string> | undefined)[] = [
      undefined,
      { authorization: 'Basic abc' },
      { authorization: 'Bearer' },
      { authorization: `Bearer ${'a'.repeat(9000)}` },
      bearer('garbage'),
      bearer('sig_test_AbCdEf0123456789'),
      bearer(expired),
      bearer(wrongIss),
      bearer(anon),
    ];
    const bodies = new Set<string>();
    for (const h of headers) {
      const res = await app.inject({ url: '/v1/me', ...(h ? { headers: h } : {}) });
      expect(res.statusCode).toBe(401);
      const { error } = res.json<{ error: { code: string; message: string; request_id: string } }>();
      bodies.add(`${error.code}|${error.message}`);
    }
    expect([...bodies]).toEqual(['unauthenticated|Authentication required']);
    expect(await n('SELECT count(*) n FROM users')).toBe(before);
  });

  it('JWKS down → 503 auth_unavailable, no user created', async () => {
    const { app, clock } = build({}, { jwksDown: true });
    const sub = randomUUID();
    const res = await app.inject({ url: '/v1/me', headers: bearer(await sign(clock, { key: keys.privateKey, claims: { sub } })) });
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('auth_unavailable');
    expect(await n(`SELECT count(*) n FROM users WHERE id = '${sub}'`)).toBe(0);
  });

  it('token and email never reach logs', async () => {
    const { app, clock } = build();
    const t = await sign(clock, { key: keys.privateKey, claims: { email: 'canary-mail@example.com' } });
    await app.inject({ url: '/v1/me', headers: bearer(t) });
    await app.inject({ url: '/v1/me', headers: bearer(`${t}x`) });
    const out = lines.join('');
    expect(out).not.toContain(t.slice(20, 60));
    expect(out).not.toContain('canary-mail');
  });
});

describe('cross-tenant', () => {
  it('each token sees only itself; caller cannot select another user via query/body/headers', async () => {
    const { app, clock } = build();
    const [a, b] = [randomUUID(), randomUUID()];
    const ta = await sign(clock, { key: keys.privateKey, claims: { sub: a, email: 'a@example.com' } });
    const tb = await sign(clock, { key: keys.privateKey, claims: { sub: b, email: 'b@example.com' } });
    expect((await app.inject({ url: '/v1/me', headers: bearer(tb) })).json()).toEqual({ id: b, email: 'b@example.com' });
    const res = await app.inject({ url: `/v1/me?id=${b}&user_id=${b}`, headers: { ...bearer(ta), 'x-user-id': b } });
    expect(res.json()).toEqual({ id: a, email: 'a@example.com' });
    expect((await db.admin.query<{ email: string }>(`SELECT email FROM users WHERE id = '${b}'`)).rows[0]?.email).toBe('b@example.com');
  });
});

describe('rate limits', () => {
  it('per-IP: 429 + Retry-After counting failed auth too; window resets', async () => {
    const { app, clock } = build({ RATE_LIMIT_IP_PER_MINUTE: '3' });
    for (let i = 0; i < 3; i++) expect((await app.inject('/v1/me')).statusCode).toBe(401);
    const res = await app.inject('/v1/me');
    expect(res.statusCode).toBe(429);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('rate_limited');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    clock.advance(60_000);
    expect((await app.inject('/v1/me')).statusCode).toBe(401);
  });

  it('per-user: one user throttled, another unaffected', async () => {
    const { app, clock } = build({ RATE_LIMIT_USER_PER_MINUTE: '2' });
    const ta = await sign(clock, { key: keys.privateKey });
    const tb = await sign(clock, { key: keys.privateKey });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await app.inject({ url: '/v1/me', headers: bearer(ta) })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
    expect((await app.inject({ url: '/v1/me', headers: bearer(tb) })).statusCode).toBe(200);
  });
});
