import { randomUUID } from 'node:crypto';
import { processConfigJob } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P3.7 end to end: declared redirect settings → config job (worker role) → incident → corrected → resolved; ownership.
const baseEnv = {
  APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321',
  ALERT_TOKEN_SECRET: 'a-very-long-alert-token-secret-0123456789', EMAIL_WEBHOOK_SECRET: `whsec_${Buffer.from('webhook-signing-key-0123456789').toString('base64')}`,
  RATE_LIMIT_IP_PER_MINUTE: '10000', RATE_LIMIT_USER_PER_MINUTE: '10000', RATE_LIMIT_PUBLIC_PER_MINUTE: '10000',
};
const logger = createLogger({ level: 'silent', name: 'test' });
let db: TestDatabase;
let keys: Keys;
let app: App;
const clock = new FakeClock('2026-06-01T12:00:00Z');
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  app = buildApp({ config: parseConfig(baseEnv), pool: db.poolAs('api'), logger, verifyToken, clock });
}, 120_000);
afterAll(async () => {
  await db.drop();
});

async function user(): Promise<{ authorization: string }> {
  const id = randomUUID();
  return { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
}
type Headers = Awaited<ReturnType<typeof user>>;
async function call(headers: Headers, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null) as Record<string, unknown> & { id: string } };
}
const good = { appOrigin: 'https://app.example.com', redirectUris: ['https://app.example.com/cb'], callbackPath: '/cb' };
const path = (pid: string, env = 'live'): string => `/v1/projects/${pid}/environments/${env}/oauth-config`;

describe('OAuth declared-config API', () => {
  it('saves, compares, opens an incident through the job, and resolves it once corrected or removed', async () => {
    const me = await user();
    const pid = (await call(me, 'POST', '/v1/projects', { name: 'App', workflow: 'vercel' })).json.id;
    expect((await call(me, 'GET', path(pid))).json).toEqual({ config: null, result: null });
    const environmentId = (await db.admin.query<{ id: string }>("SELECT id FROM environments WHERE project_id = $1 AND kind = 'live'", [pid])).rows[0]?.id ?? '';
    const worker = db.poolAs('worker_core');
    const sync = () => processConfigJob(worker, { projectId: pid, environmentId, now: clock.now() });

    const bad = await call(me, 'PUT', path(pid), { ...good, redirectUris: ['http://localhost:3000/cb'] });
    expect(bad.status).toBe(200);
    expect(bad.json['result']).toMatchObject({ consistent: false });
    expect((await db.admin.query("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'config' AND status = 'pending'", [pid])).rowCount).toBe(1);
    expect(await sync()).toEqual({ opened: 1, resolved: 0 });
    expect(await sync()).toEqual({ opened: 0, resolved: 0 }); // the same save is one occurrence

    clock.advance(1000);
    expect((await call(me, 'PUT', path(pid), good)).json['result']).toMatchObject({ consistent: true });
    expect(await sync()).toEqual({ opened: 0, resolved: 1 });

    clock.advance(1000);
    await call(me, 'PUT', path(pid), { ...good, redirectUris: ['https://app.example.com/cb/'] });
    expect((await sync()).opened).toBe(1);
    expect((await call(me, 'DELETE', path(pid))).status).toBe(204);
    expect((await call(me, 'DELETE', path(pid))).status).toBe(204);
    expect(await sync()).toEqual({ opened: 0, resolved: 1 });
    expect((await call(me, 'GET', path(pid, 'test'))).json).toEqual({ config: null, result: null });
  });

  it('refuses another user, an unknown environment, and bodies with more than the declared fields', async () => {
    const owner = await user();
    const other = await user();
    const pid = (await call(owner, 'POST', '/v1/projects', { name: 'App', workflow: 'vercel' })).json.id;
    expect((await call(owner, 'PUT', path(pid), good)).status).toBe(200);
    expect((await call(other, 'GET', path(pid))).status).toBe(404);
    expect((await call(other, 'PUT', path(pid), good)).status).toBe(404);
    expect((await call(other, 'DELETE', path(pid))).status).toBe(404);
    expect((await call(owner, 'GET', path(pid, 'staging'))).status).toBe(404);
    expect((await call(owner, 'PUT', path(pid), { ...good, clientSecret: 'x' })).status).toBe(400);
    expect((await call(owner, 'PUT', path(pid), { ...good, redirectUris: ['https://app.example.com/cb?code=1'] })).status).toBe(400);
    expect((await call(owner, 'GET', path(pid))).json['config']).toMatchObject(good);
  });
});
