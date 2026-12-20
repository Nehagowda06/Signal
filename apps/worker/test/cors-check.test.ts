import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { claimDueMonitors, createMonitor, listMonitorChecks, processMonitorJob, recordCheck, withUserTx, type DueMonitor, type MonitorConfig } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, type CorsSpec } from '@signal/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runCheck } from '../src/monitor/check';
import { createSafeFetch } from '../src/monitor/safe-fetch';
import { at, incidents, type Env, type Tenant } from './helpers';

// P3.6 CORS check: a real local server answers the preflight; safeFetch is the real one (loopback admitted for the test only).
const servers: Server[] = [];
const seen: IncomingMessage[] = [];
async function serve(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const s = createServer((req, res) => { seen.push(req); answer(req, res); });
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return (s.address() as { port: number }).port;
}
afterEach(async () => {
  seen.length = 0;
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); })));
});

const fetcherFor = (port: number) => createSafeFetch({
  allowedPorts: [port], allowPrivate: false, addressPolicy: (ip) => ip === '127.0.0.1', blockedDelayMs: 0,
  resolver: { resolve4: () => Promise.resolve(['127.0.0.1']), resolve6: () => Promise.resolve([]) },
  dnsTimeoutMs: 500, connectTimeoutMs: 1000, tlsTimeoutMs: 1000, firstByteTimeoutMs: 1000, maxRedirects: 3, maxAddresses: 4, bodyCapBytes: 4096, userAgent: 'test',
});

const ORIGIN = 'https://shop.example.com';
const spec = (over: Partial<CorsSpec> = {}): CorsSpec => ({ origins: [ORIGIN], method: 'POST', headers: ['authorization', 'content-type'], credentials: false, ...over });
const monitor = (port: number, cors: CorsSpec): DueMonitor => ({
  id: 'm', projectId: 'p', environmentId: 'e', url: `http://api.test:${port}/pay`, host: 'api.test', timeoutMs: 3000, expectedStatus: [{ from: 200, to: 299 }],
  latencyThresholdMs: null, assertions: [], configVersion: 1, leaseId: 'l', cors,
});
const check = async (headers: Record<string, string>, over: Partial<CorsSpec> = {}, status = 204) => {
  const port = await serve((_q, res) => { res.writeHead(status, headers).end(); });
  return runCheck(monitor(port, spec(over)), fetcherFor(port));
};
const GOOD = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Authorization, Content-Type' };

describe('preflight', () => {
  it('asks like a browser: OPTIONS with the origin and the requested method and headers, nothing else', async () => {
    expect(await check(GOOD)).toMatchObject({ class: 'pass', status: 204, errorCode: null, assertions: [{ i: 0, ok: true }] });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('OPTIONS');
    expect(seen[0]?.headers).toMatchObject({ origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' });
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.headers.authorization).toBeUndefined();
  });
  it.each([
    ['cors_no_allow_origin', {}, {}, 204],
    ['cors_origin_mismatch', { ...GOOD, 'access-control-allow-origin': `${ORIGIN}/` }, {}, 204],
    ['cors_wildcard_credentials', { ...GOOD, 'access-control-allow-origin': '*' }, { credentials: true }, 204],
    ['cors_no_credentials', GOOD, { credentials: true }, 204],
    ['cors_header', { ...GOOD, 'access-control-allow-headers': 'content-type' }, {}, 204],
    ['cors_header', { ...GOOD, 'access-control-allow-headers': '*' }, {}, 204], // * never covers Authorization
    ['cors_method', { ...GOOD, 'access-control-allow-methods': 'GET' }, { method: 'DELETE' as const }, 204],
    ['cors_preflight_failed', GOOD, {}, 401],
    ['cors_preflight_failed', { location: 'http://elsewhere.test/' }, {}, 302], // a redirect is not followed
  ])('reports %s', async (errorCode, headers, over, status) => {
    expect(await check(headers as Record<string, string>, over, status)).toMatchObject({ class: 'fail', errorCode, status });
    expect(seen).toHaveLength(1);
  });
  it('GET also checks the real answer', async () => {
    const port = await serve((req, res) => { res.writeHead(req.method === 'OPTIONS' ? 204 : 401, req.method === 'OPTIONS' ? GOOD : {}).end(); });
    expect(await runCheck(monitor(port, spec({ method: 'GET' })), fetcherFor(port))).toMatchObject({ class: 'fail', errorCode: 'cors_no_allow_origin' });
    expect(seen.map((r) => r.method)).toEqual(['OPTIONS', 'GET']);
  });
  it('a plain GET is asked without a preflight, as a browser does: an OPTIONS that fails is not reported', async () => {
    const port = await serve((req, res) => { res.writeHead(req.method === 'OPTIONS' ? 404 : 401, req.method === 'OPTIONS' ? {} : { 'access-control-allow-origin': ORIGIN }).end(); });
    expect(await runCheck(monitor(port, spec({ method: 'GET', headers: [] })), fetcherFor(port))).toMatchObject({ class: 'pass', status: 401, errorCode: null });
    expect(seen.map((r) => r.method)).toEqual(['GET']);
  });
  it('a plain GET still needs the answer to allow the origin', async () => {
    const port = await serve((_q, res) => { res.writeHead(200).end(); });
    expect(await runCheck(monitor(port, spec({ method: 'GET', headers: ['Accept'] })), fetcherFor(port))).toMatchObject({ class: 'fail', errorCode: 'cors_no_allow_origin', status: 200 });
  });
  it('each origin is asked; the first that fails names the error', async () => {
    const port = await serve((req, res) => { res.writeHead(204, req.headers.origin === ORIGIN ? GOOD : {}).end(); });
    const out = await runCheck(monitor(port, spec({ origins: [ORIGIN, 'https://www.shop.example.com'] })), fetcherFor(port));
    expect(out).toMatchObject({ class: 'fail', errorCode: 'cors_no_allow_origin', assertions: [{ i: 0, ok: true }, { i: 1, ok: false, actual: 'no Access-Control-Allow-Origin header' }] });
  });
  it('a private address is still blocked, and header values that could split the request never go out', async () => {
    const port = await serve((_q, res) => { res.writeHead(204).end(); });
    const blocked = createSafeFetch({
      allowedPorts: [port], allowPrivate: false, blockedDelayMs: 0, resolver: { resolve4: () => Promise.resolve(['10.0.0.1']), resolve6: () => Promise.resolve([]) },
      dnsTimeoutMs: 500, connectTimeoutMs: 500, tlsTimeoutMs: 500, firstByteTimeoutMs: 500, maxRedirects: 1, maxAddresses: 2, bodyCapBytes: 100, userAgent: 'test',
    });
    expect(await runCheck(monitor(port, spec()), blocked)).toMatchObject({ class: 'blocked_target' });
    for (const bad of [spec({ origins: ['https://a.com\r\nX-Evil: 1'] }), spec({ headers: ['a\r\nx-evil'] })]) {
      expect(await runCheck(monitor(port, bad), fetcherFor(port))).toMatchObject({ class: 'blocked_target' });
    }
    expect(seen).toHaveLength(0);
  });
});

describe('incident', () => {
  let env: Env;
  beforeAll(async () => {
    const db = await createTestDatabase();
    env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
  }, 120_000);
  afterAll(async () => {
    await env.db.drop();
  });

  const create = (t: Tenant, cors: CorsSpec) => {
    const config: MonitorConfig = {
      name: 'Pay API', url: 'https://api.example.com/pay', host: 'api.example.com', intervalSeconds: 300, timeoutMs: 5000, expectedStatus: [{ from: 200, to: 299 }],
      latencyThresholdMs: null, assertions: [], failThreshold: 2, recoverThreshold: 1, enabled: true, cors,
    };
    return withUserTx(env.api, t.userId, (tx) => createMonitor(tx, { projectId: t.projectId, env: 'live', config, maxMonitors: 10, now: at(0) }));
  };

  it('two failed checks open a CORS incident with the origin and what the server sent; a pass resolves it', async () => {
    const t = await createTestTenant(env.api, 'live');
    const created = await create(t, spec());
    expect(created.cors).toEqual(spec());
    const runner = env.db.poolAs('worker_monitor');
    const run = async (s: number, ok: boolean) => {
      await env.q("UPDATE monitors SET next_run_at = $2, lease_id = NULL, leased_until = NULL WHERE id = $1", [created.id, at(s).toISOString()]);
      const due = (await claimDueMonitors(runner, { now: at(s), limit: 50, leaseMs: 60_000, workerId: 'w' })).find((m) => m.id === created.id);
      if (due === undefined) throw new Error('not claimed');
      expect(due.cors).toEqual(spec());
      await recordCheck(runner, due, ok
        ? { class: 'pass', status: 204, ms: 5, errorCode: null, bytes: 0, assertions: [{ i: 0, ok: true }] }
        : { class: 'fail', status: 401, ms: 5, errorCode: 'cors_preflight_failed', bytes: 0, assertions: [{ i: 0, ok: false, actual: 'no Access-Control-Allow-Origin header' }] }, at(s));
      return processMonitorJob(env.worker, { projectId: t.projectId, monitorId: created.id, now: at(s + 1) });
    };
    await run(1000, false);
    expect(await run(2000, false)).toEqual({ action: 'opened' });
    const [inc] = (await incidents(env, t)).filter((i) => i.kind === 'cors_misconfig');
    expect(inc).toMatchObject({ status: 'open', subject_key: created.id, severity: 'high' });
    const [{ last_evidence: evidence }] = await env.q<{ last_evidence: Record<string, string> }>('SELECT last_evidence FROM incidents WHERE id = $1', [inc?.id]) as [{ last_evidence: Record<string, string> }];
    expect(evidence).toMatchObject({ origin: ORIGIN, received: 'no Access-Control-Allow-Origin header', last_error: 'cors_preflight_failed' });
    expect(fixGuide({ kind: 'cors_misconfig', evidence })).toMatchObject({ code: 'NET_CORS_PREFLIGHT', generic: false });
    expect(await run(3000, true)).toEqual({ action: 'resolved' });
    const history = await withUserTx(env.api, t.userId, (tx) => listMonitorChecks(tx, { projectId: t.projectId, monitorId: created.id, limit: 10 }));
    expect(history.items).toHaveLength(3);
  });

  it('a health monitor cannot be turned into a CORS check, and the table refuses cors on the wrong kind', async () => {
    const t = await createTestTenant(env.api, 'live');
    await expect(env.q(
      `INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, cors) VALUES ($1, $2, 'x', 'https://a.example.com', 'a.example.com', 300, 1000, '[{"from":200,"to":299}]', '{}')`,
      [t.projectId, t.environmentId])).rejects.toMatchObject({ code: '23514' });
  });
});
