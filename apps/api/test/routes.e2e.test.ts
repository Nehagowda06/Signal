import { randomUUID } from 'node:crypto';
import { processRouteJob } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor, type Monitor } from '../../../packages/sdk/src';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P4 exit (Fastify): a REAL customer Fastify app with the SDK plugin → ingest over HTTP → Postgres → route job → incidents.
const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
const logger = createLogger({ level: 'silent', name: 'test' });
const clock = new FakeClock('2026-06-01T12:00:00Z');
let db: TestDatabase;
let keys: Keys;
let api: App;
let ingestUrl: string;
let customer: FastifyInstance | undefined;
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  api = buildApp({ config: parseConfig(baseEnv), pool: db.poolAs('api'), logger, verifyToken });
  ingestUrl = await api.listen({ port: 0, host: '127.0.0.1' });
}, 120_000);
afterAll(async () => {
  await customer?.close();
  await api.close();
  await db.drop();
});

async function tenant(): Promise<{ projectId: string; secret: string; headers: { authorization: string } }> {
  const id = randomUUID();
  const headers = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
  const p = (await api.inject({ method: 'POST', url: '/v1/projects', headers, payload: { name: 'app', workflow: 'custom' } })).json<{ id: string }>();
  const k = (await api.inject({ method: 'POST', url: `/v1/projects/${p.id}/environments/test/keys`, headers, payload: { label: 'sdk' } })).json<{ secret: string }>();
  return { projectId: p.id, secret: k.secret, headers };
}

async function customerApp(m: Monitor): Promise<string> {
  const app = Fastify();
  await app.register(m.fastify({ shape: true }));
  app.get('/users/:id', () => ({ id: 'u1', name: 'n' }));
  app.post('/pay', () => { throw new Error('database is down'); });
  app.get('/me', (_req, reply) => reply.status(401).send({ error: 'no session' }));
  customer = app;
  return app.listen({ port: 0, host: '127.0.0.1' });
}

describe('Fastify app with the SDK plugin', () => {
  it('reports templates, statuses and shapes; errors and sign-in refusals open incidents; no path or value is stored', async () => {
    const t = await tenant();
    const m = createMonitor({ apiKey: t.secret, ingestUrl, delivery: 'await' });
    const url = await customerApp(m);
    for (let i = 0; i < 3; i++) await fetch(`${url}/users/canary-user-${i}?token=canary`);
    for (let i = 0; i < 4; i++) expect((await fetch(`${url}/pay`, { method: 'POST', body: '{"card":"4242424242424242"}', headers: { 'content-type': 'application/json' } })).status).toBe(500);
    for (let i = 0; i < 12; i++) await fetch(`${url}/me`, { headers: { authorization: 'Bearer canary-token' } });

    const q = async (sql: string): Promise<Record<string, unknown>[]> => (await db.admin.query<Record<string, unknown>>(sql, [t.projectId])).rows;
    for (let i = 0; i < 100; i++) {
      await m.flush();
      if ((await q('SELECT 1 FROM request_seen WHERE project_id = $1 AND done')).length === 19) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(await q('SELECT route, method, sum(total)::int AS n, sum(server_err)::int AS e, sum(auth_fail)::int AS a FROM route_stats WHERE project_id = $1 GROUP BY 1, 2 ORDER BY 1')).toEqual([
      { route: '/me', method: 'GET', n: 12, e: 0, a: 12 },
      { route: '/pay', method: 'POST', n: 4, e: 4, a: 0 },
      { route: '/users/:id', method: 'GET', n: 3, e: 0, a: 0 },
    ]);
    expect(await q("SELECT keys FROM route_shapes WHERE project_id = $1 AND route = '/users/:id'")).toEqual([{ keys: 'id:string,name:string' }]);

    const environmentId = String((await q("SELECT id FROM environments WHERE project_id = $1 AND kind = 'test'"))[0]?.['id']);
    await processRouteJob(db.poolAs('worker_core'), { projectId: t.projectId, environmentId, now: new Date() });
    expect((await q('SELECT kind, subject_key FROM incidents WHERE project_id = $1 ORDER BY kind'))).toEqual([
      { kind: 'auth_failure_spike', subject_key: 'unknown:GET /me' },
      { kind: 'route_errors', subject_key: 'unknown:POST /pay' },
    ]);
    const everything = JSON.stringify([
      await q('SELECT * FROM request_seen WHERE project_id = $1'), await q('SELECT * FROM route_stats WHERE project_id = $1'),
      await q('SELECT * FROM route_shapes WHERE project_id = $1'), await q('SELECT * FROM incidents WHERE project_id = $1'),
    ]);
    expect(everything).not.toMatch(/canary|4242|no session|database is down/);
  }, 30_000);
});
