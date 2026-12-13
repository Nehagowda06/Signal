import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor } from '../../../packages/sdk/src';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// SDK → real HTTP → real Fastify app → real Postgres. The only mock is the clock.
const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
const logger = createLogger({ level: 'silent', name: 'test' });
const clock = new FakeClock('2026-06-01T12:00:00Z');
let db: TestDatabase;
let keys: Keys;
let app: App;
let url: string;
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  app = buildApp({ config: parseConfig(baseEnv), pool: db.poolAs('api'), logger, verifyToken });
  url = await app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => {
  await app.close();
  await db.drop();
});

async function tenant(env: 'test' | 'live' = 'test'): Promise<{ projectId: string; secret: string }> {
  const id = randomUUID();
  const jwt = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
  const p = (await app.inject({ method: 'POST', url: '/v1/projects', headers: jwt, payload: { name: 'app', workflow: 'supabase' } })).json<{ id: string }>();
  const k = (await app.inject({ method: 'POST', url: `/v1/projects/${p.id}/environments/${env}/keys`, headers: jwt, payload: { label: 'sdk' } })).json<{ secret: string }>();
  return { projectId: p.id, secret: k.secret };
}
const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]> => (await db.admin.query<T>(sql, params)).rows;
const event = (id: string, over: Record<string, unknown> = {}) => ({ id, type: 'invoice.paid', livemode: false, data: { object: { object: 'invoice', id: 'in_9' } }, ...over });

describe('SDK end-to-end against the real ingest API + Postgres', () => {
  it('ping, handler success, handler failure, rejected signature, duplicate processing, test event', async () => {
    const t = await tenant();
    const m = createMonitor({ apiKey: t.secret, ingestUrl: url, delivery: 'await', release: 'v9' });
    expect(await m.ping()).toEqual({ ok: true, environment: 'test' });

    const good = m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.verify(() => event('evt_good'));
      await ctx.step('write_db', () => [1, 2, 3]);
      await ctx.fetch('stripe', `${url}/v1/ping`, { method: 'POST', body: '{}' }, { timeoutMs: 1000 }); // 401 from API: http_error, still reported
      return { status: 200 };
    });
    const bad = m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => event('evt_bad'));
      throw new Error('db exploded');
    });
    const forged = m.webhook({ provider: 'stripe' }, async (ctx) => {
      await ctx.verify(() => Promise.reject(new Error('bad sig')));
    });
    const twice = m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => event('evt_twice'));
    });
    await good();
    await expect(bad()).rejects.toThrow('db exploded');
    await expect(forged()).rejects.toThrow('bad sig');
    await twice();
    await twice(); // provider redelivery handled twice = double processing evidence
    expect((await m.sendTestEvent()).ok).toBe(true);
    expect((await m.flush()).pending).toBe(0);

    const rows = await q<{ event_id: string | null; signature: string; outcome: string | null; synthetic: boolean; release: string | null; sdk_runtime: string | null; error_message: string | null; steps: unknown }>(
      'SELECT event_id, signature, outcome, synthetic, release, sdk_runtime, error_message, steps FROM deliveries WHERE project_id = $1', [t.projectId]);
    expect(rows).toHaveLength(6);
    const by = (id: string) => rows.filter((r) => r.event_id === id);
    expect(by('evt_good')[0]).toMatchObject({ signature: 'valid', outcome: 'processed', release: 'v9' });
    expect(by('evt_good')[0]?.steps).toEqual([expect.objectContaining({ name: 'write_db', ok: true, rows: 3 })]);
    expect(by('evt_bad')[0]).toMatchObject({ signature: 'valid', outcome: 'failed', error_message: 'db exploded' });
    expect(by('evt_twice')).toHaveLength(2);
    expect(rows.filter((r) => r.signature === 'invalid')).toHaveLength(1);
    expect(rows.filter((r) => r.synthetic)).toHaveLength(1);
    expect(rows.every((r) => r.sdk_runtime === 'node')).toBe(true);
    // events derived from verified deliveries only: good, bad, twice (1 row for 2 deliveries). Forged/test never create one.
    expect((await q('SELECT event_id FROM events WHERE project_id = $1 ORDER BY event_id', [t.projectId])).map((r) => r.event_id)).toEqual(['evt_bad', 'evt_good', 'evt_twice']);
    expect((await q('SELECT count(*)::int n FROM delivery_calls WHERE project_id = $1', [t.projectId]))[0]).toEqual({ n: 1 });
    expect(m.stats()).toMatchObject({ dropped: 0, rejected: 0 });
  });

  it('wrong/revoked key: host unaffected, SDK pauses, nothing stored', async () => {
    const t = await tenant();
    const wrong = `sig_test_${'B'.repeat(43)}`;
    const warns: string[] = [];
    const m = createMonitor({ apiKey: wrong, ingestUrl: url, delivery: 'await', onWarn: (w) => warns.push(w) });
    expect(await m.webhook({ provider: 'stripe' }, (ctx) => { ctx.verify(() => event('evt_x')); return 7; })()).toBe(7);
    expect(await m.ping()).toEqual({ ok: false, error: 'auth' });
    expect(m.stats().dropped).toBeGreaterThan(0);
    expect(warns.join()).toContain('API key');
    expect((await q('SELECT 1 FROM deliveries WHERE project_id = $1', [t.projectId])).length).toBe(0);
  });

  it('test key + livemode:true event is flagged, not rerouted', async () => {
    const t = await tenant('test');
    const m = createMonitor({ apiKey: t.secret, ingestUrl: url, delivery: 'await' });
    await m.webhook({ provider: 'stripe' }, (ctx) => { ctx.verify(() => event('evt_live', { livemode: true })); })();
    expect((await q('SELECT env_mismatch FROM deliveries WHERE project_id = $1', [t.projectId]))[0]).toEqual({ env_mismatch: true });
  });

  it('50 concurrent webhooks through one SDK instance: all delivered once, exact counters, no 5xx', async () => {
    const t = await tenant();
    const m = createMonitor({ apiKey: t.secret, ingestUrl: url, delivery: 'await' });
    const h = m.webhook({ provider: 'stripe' }, (ctx) => { ctx.verify(() => event('evt_conc')); return { status: 200 }; });
    await Promise.all(Array.from({ length: 50 }, () => h()));
    await m.flush();
    expect((await q('SELECT count(*)::int n FROM deliveries WHERE project_id = $1', [t.projectId]))[0]).toEqual({ n: 50 });
    expect((await q('SELECT count(*)::int n FROM events WHERE project_id = $1', [t.projectId]))[0]).toEqual({ n: 1 });
    expect(m.stats()).toMatchObject({ dropped: 0, rejected: 0 });
  });
});

describe('P2.5 against the real API + Postgres', () => {
  it('requireEnv reports names only: the missing name is stored as not present, set names as present, no value anywhere', async () => {
    const t = await tenant();
    const CANARY = 'canary-env-value-0002';
    const m = createMonitor({ apiKey: t.secret, ingestUrl: url, delivery: 'await' });
    expect(await m.requireEnv(['SET_ONE', 'MISSING_ONE'], (n) => (n === 'SET_ONE' ? CANARY : undefined))).toEqual(['MISSING_ONE']);
    const rows = await q<{ name: string; present: boolean }>('SELECT name, present FROM config_reports WHERE project_id = $1 ORDER BY name', [t.projectId]);
    expect(rows).toEqual([{ name: 'MISSING_ONE', present: false }, { name: 'SET_ONE', present: true }]);
    expect(JSON.stringify(await q('SELECT * FROM config_reports', []))).not.toContain(CANARY);
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'config' AND status = 'pending'", [t.projectId])).toHaveLength(1);
  });

  it('edge(): a Response >= 400 and a throw are stored as failed deliveries; the Response and the original error come back unchanged', async () => {
    const t = await tenant();
    const m = createMonitor({ apiKey: t.secret, ingestUrl: url, delivery: 'await' });
    const refused = new Response('no', { status: 500 });
    expect(await m.edge({ provider: 'stripe' }, (_req, ctx) => { ctx.verify(() => event('evt_edge_1')); return refused; })(new Request('http://localhost/fn', { method: 'POST', body: 'x' }))).toBe(refused);
    const boom = new Error('edge exploded');
    await expect(m.edge({ provider: 'stripe' }, (_req, ctx) => { ctx.verify(() => event('evt_edge_2')); throw boom; })(new Request('http://localhost/fn', { method: 'POST', body: 'x' }))).rejects.toBe(boom);
    await m.flush();
    const rows = await q<{ event_id: string; outcome: string; http_status_returned: number | null }>('SELECT event_id, outcome, http_status_returned FROM deliveries WHERE project_id = $1 ORDER BY event_id', [t.projectId]);
    expect(rows).toEqual([
      { event_id: 'evt_edge_1', outcome: 'failed', http_status_returned: 500 },
      { event_id: 'evt_edge_2', outcome: 'failed', http_status_returned: null },
    ]);
  });
});
