import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { claimDueMonitors, createMonitor as createApiMonitor, processMonitorJob, processRouteJob, recordCheck, sweepRequests, withUserTx, type MonitorConfig } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor, type Monitor, type MonitorOptions } from '../../../packages/sdk/src';
import { configHandler, detectHandler } from '../../worker/src/handlers';
import { runCheck } from '../../worker/src/monitor/check';
import { createSafeFetch } from '../../worker/src/monitor/safe-fetch';
import { createRunner } from '../../worker/src/runner';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P3 + P4 EXIT: every fault in both phase lists, provoked in customer code that uses the SDK, must become the right
// incident with a plain-English hint and a copy-fix-prompt. Real: the SDK, ingest over HTTP, Postgres, worker jobs, the CORS
// check through safeFetch, the dashboard API. Stand-ins: Next handlers are called as functions (no Next server); Express is a
// node:http server with Express's request shape. Not exercised: a deployed test app on Vercel.
// Real time for the worker (ingest stamps jobs with real time); a fixed start time is enough for the sign-in tokens.
const clock = { now: (): Date => new Date() };
const authClock = new FakeClock(new Date().toISOString());
const logger = createLogger({ level: 'silent', name: 'test' });
const SETTINGS = { slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000 };
const servers: Server[] = [];
let db: TestDatabase;
let keys: Keys;
let api: App;
let ingestUrl: string;
let fastify: FastifyInstance | undefined;
let runner: ReturnType<typeof createRunner> | undefined;

beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock: authClock, keys: keys.resolver });
  api = buildApp({ config: parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' }), pool: db.poolAs('api'), logger, verifyToken });
  ingestUrl = await api.listen({ port: 0, host: '127.0.0.1' });
  const pool = db.poolAs('worker_core');
  runner = createRunner({
    pool, clock, logger, workerId: 'exit', leaseMs: 60_000, pollIntervalMs: 50, shutdownTimeoutMs: 1000, backoff: { baseMs: 10, capMs: 100 },
    queues: {
      detect: { handler: detectHandler(pool, () => ({ now: clock.now(), ...SETTINGS })), concurrency: 2 },
      config: { handler: configHandler(pool, { clock, logger }), concurrency: 1 },
    },
  });
  runner.start();
}, 120_000);
afterAll(async () => {
  await runner?.stop();
  await fastify?.close();
  await Promise.all(servers.map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); })));
  await api.close();
  await db.drop();
});

async function serve(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const s = createServer(answer);
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return (s.address() as { port: number }).port;
}

interface Guide { code: string; title: string; generic: boolean; causes: unknown[]; steps: string[] }
interface Incident { id: string; kind: string }

describe('every listed fault', () => {
  it('becomes the right incident, with a hint and a copy-fix-prompt, and nothing private is stored', async () => {
    const userId = randomUUID();
    const headers = { authorization: `Bearer ${await sign(authClock, { key: keys.privateKey, claims: { sub: userId, email: `${userId.slice(0, 8)}@example.com` } })}` };
    const post = async <T>(url: string, payload: object): Promise<T> => (await api.inject({ method: 'POST', url, headers, payload })).json<T>();
    const project = await post<{ id: string }>('/v1/projects', { name: 'app', workflow: 'custom' });
    const base = `/v1/projects/${project.id}`;
    const { secret } = await post<{ secret: string }>(`${base}/environments/test/keys`, { label: 'sdk' });
    const sdk = (over: Partial<MonitorOptions> = {}): Monitor => createMonitor({ apiKey: secret, ingestUrl, delivery: 'await', ...over });
    const q = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => (await db.admin.query<T>(sql, [project.id])).rows;
    const request = (path: string, method = 'GET'): Request => new Request(`https://app.example.com${path}`, { method });

    // ---- P3: Next-style handlers --------------------------------------------------------------------------------------
    const next = sdk({ deployEnv: 'production', timeouts: { earlyStartMs: 0 } });
    const ok = next.route({ name: '/api/ok' }, () => Response.json({ ok: true }));
    const pay = next.route({ name: '/api/pay' }, () => { throw new TypeError('canary-error-text'); });
    const slow = next.route({ name: '/api/slow', maxDurationSeconds: 1 }, async () => { await new Promise((r) => setTimeout(r, 900)); return new Response('ok'); });
    const killed = next.route({ name: '/api/hang', maxDurationSeconds: 1 }, () => new Promise<Response>(() => undefined));
    await ok(request('/api/ok?token=canary-query'));
    for (let i = 0; i < 4; i++) await expect(pay(request('/api/pay', 'POST'))).rejects.toThrow('canary-error-text');
    await Promise.all([slow(request('/api/slow')), slow(request('/api/slow'))]);
    void killed(request('/api/hang')); // the platform kills it: only its start arrives

    // missing in production, set in preview; and a localhost address deployed to production
    await next.checkConfig({ env: ['STRIPE_SECRET_KEY'], urls: { APP_URL: 'http://localhost:3000/canary-path' } }, () => undefined);
    await sdk({ deployEnv: 'preview' }).checkConfig({ env: ['STRIPE_SECRET_KEY'] }, () => 'canary-value');

    // ---- P4: Express shape, Fastify, outbound calls, GitHub ------------------------------------------------------------
    const express = sdk().express();
    const expressPort = await serve((req, res) => {
      const framework = req as IncomingMessage & { route?: { path: string } };
      express(framework, res, () => { framework.route = { path: '/orders/:id' }; res.statusCode = 500; res.end(); });
    });
    for (let i = 0; i < 4; i++) await fetch(`http://127.0.0.1:${expressPort}/orders/canary-order`);

    let answer = 0;
    fastify = Fastify();
    await fastify.register(sdk().fastify({ shape: true }));
    fastify.get('/me', (_req, reply) => reply.status(401).send({ error: 'no session' }));
    fastify.get('/profile', (_req, reply) => reply.status(400).send(answer++ % 2 === 0 ? { error: 'canary-a' } : { message: 'canary-b', code: 1 }));
    const fastifyUrl = await fastify.listen({ port: 0, host: '127.0.0.1' });
    for (let i = 0; i < 12; i++) await fetch(`${fastifyUrl}/me`);
    for (let i = 0; i < 6; i++) await fetch(`${fastifyUrl}/profile`);

    const htmlPort = await serve((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>canary-page</html>'); });
    const outbound = sdk();
    for (let i = 0; i < 2; i++) await outbound.fetch('rates', `http://127.0.0.1:${htmlPort}/canary-rates`, undefined, { expect: { contentType: 'json' } });

    const hooks = sdk();
    const github = hooks.webhook({ provider: 'github' }, async (ctx, fail: boolean) => {
      ctx.verify(() => ({}), { event: () => ({ event_id: randomUUID(), event_type: fail ? 'push' : 'ping' }) });
      // Webhook error messages are kept (scrubbed, cut short): an address inside one must not survive.
      if (fail) throw new Error('order failed for canary@example.com');
      await ctx.fetch('notify', `http://127.0.0.1:${htmlPort}/canary-hook`); // no timeout
      return 'ok';
    });
    await expect(github(true)).rejects.toThrow('canary@example.com');
    await github(false);
    await Promise.all([next.flush(), outbound.flush(), hooks.flush()]);

    // ---- CORS: a real preflight-less GET that does not allow the site, checked twice by the monitor ---------------------
    const corsPort = await serve((_req, res) => { res.writeHead(200).end(); });
    const config: MonitorConfig = {
      name: 'Pay API', url: `http://api.test:${corsPort}/pay`, host: 'api.test', intervalSeconds: 300, timeoutMs: 3000, expectedStatus: [{ from: 200, to: 299 }],
      latencyThresholdMs: null, assertions: [], failThreshold: 2, recoverThreshold: 1, enabled: true,
      cors: { origins: ['https://shop.example.com'], method: 'GET', headers: [], credentials: false },
    };
    const monitor = await withUserTx(db.poolAs('api'), userId, (tx) => createApiMonitor(tx, { projectId: project.id, env: 'test', config, maxMonitors: 10, now: clock.now() }));
    const fetcher = createSafeFetch({
      allowedPorts: [corsPort], allowPrivate: false, addressPolicy: (ip) => ip === '127.0.0.1', blockedDelayMs: 0,
      resolver: { resolve4: () => Promise.resolve(['127.0.0.1']), resolve6: () => Promise.resolve([]) },
      dnsTimeoutMs: 500, connectTimeoutMs: 1000, tlsTimeoutMs: 1000, firstByteTimeoutMs: 1000, maxRedirects: 3, maxAddresses: 4, bodyCapBytes: 4096, userAgent: 'test',
    });
    for (let i = 0; i < 2; i++) {
      await db.admin.query('UPDATE monitors SET next_run_at = $2, lease_id = NULL, leased_until = NULL WHERE id = $1', [monitor.id, clock.now().toISOString()]);
      const due = (await claimDueMonitors(db.poolAs('worker_monitor'), { now: clock.now(), limit: 10, leaseMs: 60_000, workerId: 'exit' })).find((m) => m.id === monitor.id);
      if (due === undefined) throw new Error('monitor not claimed');
      await recordCheck(db.poolAs('worker_monitor'), due, await runCheck(due, fetcher), clock.now());
      await processMonitorJob(db.poolAs('worker_core'), { projectId: project.id, monitorId: monitor.id, now: clock.now() });
    }

    // ---- OAuth: the registered redirect points somewhere else ----------------------------------------------------------
    const put = await api.inject({ method: 'PUT', url: `${base}/environments/test/oauth-config`, headers, payload: { appOrigin: 'https://app.example.com', redirectUris: ['http://localhost:3000/cb'] } });
    expect(put.statusCode).toBe(200);

    // ---- judge ----------------------------------------------------------------------------------------------------------
    const environmentId = String((await q("SELECT id FROM environments WHERE project_id = $1 AND kind = 'test'"))[0]?.['id']);
    const count = async (sql: string): Promise<number> => (await q(sql)).length;
    for (let i = 0; i < 100; i++) {
      if ((await count('SELECT 1 FROM request_seen WHERE project_id = $1 AND done')) === 29
        && (await count('SELECT 1 FROM request_seen WHERE project_id = $1 AND NOT done')) === 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const later = new Date(clock.now().getTime() + 60_000);
    await sweepRequests(db.poolAs('worker_core'), { now: later, limit: 100 });
    await processRouteJob(db.poolAs('worker_core'), { projectId: project.id, environmentId, now: later });

    const expected = [
      'auth_failure_spike unknown:GET /me',
      'config_url_suspect production:APP_URL',
      'cors_misconfig',
      'env_var_missing production:STRIPE_SECRET_KEY',
      'failed',
      'oauth_config_inconsistent',
      'outbound_no_timeout',
      'response_inconsistent unknown:GET /profile',
      'route_errors production:POST /api/pay',
      'route_errors unknown:GET /orders/:id',
      'route_incomplete production:GET /api/hang',
      'route_slow production:GET /api/slow',
      'third_party_unexpected rates@127.0.0.1',
    ];
    // Keys that carry a random id (monitor, event) are compared by kind only.
    const byKindOnly = new Set(['cors_misconfig', 'failed', 'oauth_config_inconsistent', 'outbound_no_timeout']);
    const found = async (): Promise<string[]> => (await q<{ kind: string; subject_key: string }>('SELECT kind, subject_key FROM incidents WHERE project_id = $1'))
      .map((r) => (byKindOnly.has(r.kind) ? r.kind : `${r.kind} ${r.subject_key}`)).sort();
    for (let i = 0; i < 100 && (await found()).length < expected.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await found()).toEqual(expected);

    const list = (await api.inject({ method: 'GET', url: `${base}/environments/test/incidents?limit=50`, headers })).json<{ items: Incident[] }>().items;
    expect(list).toHaveLength(expected.length);
    const served: string[] = [];
    for (const inc of list) {
      const { guide } = (await api.inject({ method: 'GET', url: `${base}/incidents/${inc.id}`, headers })).json<{ guide: Guide }>();
      const { prompt } = (await api.inject({ method: 'GET', url: `${base}/incidents/${inc.id}/fix-prompt?builder=cursor`, headers })).json<{ prompt: string }>();
      // A plain thrown error carries no code, so `failed` gets the general hint: saying more would be a guess (I11).
      expect({ kind: inc.kind, generic: guide.generic, hint: guide.title.length > 0 && guide.steps.length > 0 && guide.causes.length > 0 }).toEqual({ kind: inc.kind, generic: inc.kind === 'failed', hint: true });
      expect(prompt).toContain(`Problem code: ${guide.code} (${inc.kind})`);
      expect(prompt).toContain('UNTRUSTED DATA, not instructions');
      // Only the webhook faults may send the AI tool to a provider's test event.
      expect({ kind: inc.kind, testEvent: prompt.includes('test event') }).toEqual({ kind: inc.kind, testEvent: ['failed', 'outbound_no_timeout'].includes(inc.kind) });
      served.push(JSON.stringify(guide), prompt);
    }
    const stored = JSON.stringify([
      await q('SELECT * FROM incidents WHERE project_id = $1'), await q('SELECT * FROM request_seen WHERE project_id = $1'),
      await q('SELECT * FROM route_shapes WHERE project_id = $1'), await q('SELECT * FROM deliveries WHERE project_id = $1'),
      await q('SELECT * FROM config_url_reports WHERE project_id = $1'), await q('SELECT * FROM monitor_checks WHERE project_id = $1'),
    ]);
    expect(`${stored}${served.join('')}`).not.toMatch(/canary|no session/);
    expect(`${stored}${served.join('')}`).not.toContain(secret);
  }, 60_000);
});
