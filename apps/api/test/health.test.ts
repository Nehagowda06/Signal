import { randomUUID } from 'node:crypto';
import { beat } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// Self-health (internal endpoints, readiness lag) and account deletion over HTTP (P1.10).

const TOKEN = 'm'.repeat(32);
const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
const NOW = '2026-06-01T12:00:00Z';
const clock = new FakeClock(NOW);
let db: TestDatabase;
let keys: Keys;
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
});
afterAll(async () => {
  await db.drop();
});
beforeEach(async () => {
  await db.admin.query('TRUNCATE worker_heartbeats');
});

function build(env: Record<string, string> = {}): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({ config: parseConfig({ ...baseEnv, ...env }), pool: db.poolAs('api'), logger: createLogger({ level: 'silent', name: 'test' }), verifyToken, clock });
}
const get = (app: App, url: string, token?: string) => app.inject({ method: 'GET', url, headers: token === undefined ? {} : { authorization: `Bearer ${token}` } });
const ago = (ms: number): Date => new Date(Date.parse(NOW) - ms);
const core = (oldestDueAt: string | null) => ({ pending: 0, dead: 0, oldestDueAt, mailFailed24h: 0, accountDeletionsPending: 0 });
const beatBoth = async (age = 0): Promise<void> => {
  await beat(db.poolAs('worker_core'), 'core', core(null), ago(age));
  await beat(db.poolAs('worker_monitor'), 'monitor', { due: 0, oldestDueAt: null }, ago(age));
};

async function tenant(app: App): Promise<{ headers: { authorization: string }; projectId: string; secret: string }> {
  const id = randomUUID();
  const headers = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
  const p = (await app.inject({ method: 'POST', url: '/v1/projects', headers, payload: { name: 'app', workflow: 'custom' } })).json<{ id: string }>();
  const k = (await app.inject({ method: 'POST', url: `/v1/projects/${p.id}/environments/test/keys`, headers, payload: { label: 'sdk' } })).json<{ secret: string }>();
  return { headers, projectId: p.id, secret: k.secret };
}

describe('internal endpoints', () => {
  it('do not exist without METRICS_TOKEN; wrong or missing token → 401', async () => {
    expect((await get(build(), '/internal/metrics', TOKEN)).statusCode).toBe(404);
    const app = build({ METRICS_TOKEN: TOKEN });
    for (const t of [undefined, 'm'.repeat(31), `${TOKEN}x`]) {
      expect((await get(app, '/internal/metrics', t)).statusCode).toBe(401);
      expect((await get(app, '/internal/health', t)).statusCode).toBe(401);
    }
  });

  it('dead-man: 503 until both workers beat, 503 again when one goes quiet', async () => {
    const app = build({ METRICS_TOKEN: TOKEN, HEARTBEAT_STALE_MS: '60000' });
    const down = await get(app, '/internal/health', TOKEN);
    expect([down.statusCode, down.json<{ stale: string[] }>().stale]).toEqual([503, ['core', 'monitor']]);
    await beatBoth();
    expect((await get(app, '/internal/health', TOKEN)).statusCode).toBe(200);
    await beat(db.poolAs('worker_monitor'), 'monitor', { due: 3, oldestDueAt: ago(120_000).toISOString() }, ago(61_000));
    const stale = await get(app, '/internal/health', TOKEN);
    expect([stale.statusCode, stale.json<{ stale: string[] }>().stale]).toEqual([503, ['monitor']]);
  });

  it('metrics: ingest accepted and rejected by code, worker lag; no tenant data', async () => {
    const app = build({ METRICS_TOKEN: TOKEN });
    const t = await tenant(app);
    const send = (secret: string, records: unknown) => app.inject({ method: 'POST', url: '/v1/ingest', headers: { authorization: `Bearer ${secret}` }, payload: { records } });
    const start = { kind: 'start', delivery_id: randomUUID(), provider: 'stripe', started_at: NOW };
    expect((await send(t.secret, [start, { kind: 'nonsense' }])).statusCode).toBe(202);
    expect((await send(t.secret, [{ kind: 'nonsense' }])).statusCode).toBe(422);
    expect((await send(`${t.secret}x`, [start])).statusCode).toBe(401);
    await beat(db.poolAs('worker_core'), 'core', core(ago(5000).toISOString()), ago(0));
    const body = (await get(app, '/internal/metrics', TOKEN)).json<{ ingest: unknown; workers: { kind: string; alive: boolean; lagMs: number }[] }>();
    expect(body.ingest).toEqual({ accepted: 1, rejected: { invalid_record: 2, unauthenticated: 1 } });
    expect(body.workers).toMatchObject([{ kind: 'core', alive: true, lagMs: 5000 }, { kind: 'monitor', alive: false }]);
    expect(JSON.stringify(body)).not.toContain(t.projectId);
    expect(JSON.stringify(body)).not.toContain(t.secret);
  });
});

describe('readiness: job lag cap', () => {
  it('ready with no heartbeat or small lag; 503 when the oldest due job is older than the cap', async () => {
    const app = build({ READY_MAX_JOB_LAG_MS: '60000' });
    expect((await get(app, '/readyz')).statusCode).toBe(200);
    await beat(db.poolAs('worker_core'), 'core', core(ago(59_000).toISOString()), ago(0));
    expect((await get(app, '/readyz')).statusCode).toBe(200);
    await beat(db.poolAs('worker_core'), 'core', core(ago(61_000).toISOString()), ago(0));
    expect((await get(app, '/readyz')).statusCode).toBe(503);
  });
});

describe('DELETE /v1/me', () => {
  it('202, then the token and the API keys stop working; another account is untouched', async () => {
    const app = build();
    const a = await tenant(app);
    const b = await tenant(app);
    expect((await app.inject({ method: 'DELETE', url: '/v1/me' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/v1/me', headers: a.headers })).statusCode).toBe(202);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: a.headers })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/projects', headers: a.headers, payload: { name: 'x', workflow: 'custom' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/ping', headers: { authorization: `Bearer ${a.secret}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${b.projectId}`, headers: b.headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/ping', headers: { authorization: `Bearer ${b.secret}` } })).statusCode).toBe(200);
  });
});
