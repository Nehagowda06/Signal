import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ROUTE_NAME_RE, SHAPE_RE, type RequestRecord } from '@signal/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createMonitor } from '../src';
import { routeName } from '../src/routes';
import { shapeOfJson, shapeOfResponse } from '../src/shape';
import type { NodeRequestLike, NodeResponseLike } from '../src/types';
import { KEY, monitorFor, startStub, type Stub } from './helpers';

// P3.1 / P4.1 route tracking: what is reported, what passes through untouched, and what never leaves the app.
let stub: Stub | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await stub?.close();
  stub = undefined;
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); })));
});
const requests = (): RequestRecord[] => (stub?.records ?? []).filter((r): r is RequestRecord => r.kind === 'request');
const req = (method = 'POST', url = 'https://app.example.com/api/users/42?token=sk_live_canary') =>
  new Request(url, { method, headers: { authorization: 'Bearer canary-secret' }, ...(method === 'POST' ? { body: '{"card":"4242424242424242"}' } : {}) });

describe('route()', () => {
  it('reports name, method, status and time, hands back the same Response, and leaves the request body unread', async () => {
    stub = await startStub();
    const m = monitorFor(stub, { deployEnv: 'production', release: 'abc' });
    const answer = new Response('nope', { status: 401 });
    const handler = m.route({ name: '/api/users/[id]', maxDurationSeconds: 10 }, () => answer);
    const request = req();
    expect(await handler(request)).toBe(answer);
    expect(request.bodyUsed).toBe(false);
    expect(await answer.text()).toBe('nope');
    await m.flush();
    expect(requests()).toHaveLength(1);
    expect(requests()[0]).toMatchObject({ phase: 'end', route: '/api/users/[id]', method: 'POST', status: 401, max_ms: 10_000, deploy_env: 'production', release: 'abc' });
    expect(JSON.stringify(stub.records)).not.toMatch(/canary|4242|token/);
    expect(stub.invalid).toEqual([]);
  });

  it('rethrows the original error, records 500, and treats a Next redirect or not-found as an answer', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const boom = Object.assign(new Error(['secret sk_live', 'canary123456789'].join('_')), { code: 'P2002' });
    await expect(m.route({ name: '/a' }, () => { throw boom; })(req())).rejects.toBe(boom);
    const redirect = Object.assign(new Error('r'), { digest: 'NEXT_REDIRECT;replace;/x;307;' });
    await expect(m.route({ name: '/a' }, () => Promise.reject(redirect))(req())).rejects.toBe(redirect);
    await m.flush();
    expect(requests().map((r) => [r.status, r.error_code])).toEqual(expect.arrayContaining([[500, 'p2002'], [307, 'error']]));
    expect(JSON.stringify(stub.records)).not.toContain('canary');
  });

  it('a slow request announces itself first; preflights are not counted', async () => {
    stub = await startStub();
    const m = monitorFor(stub, { timeouts: { earlyStartMs: 10 } });
    await m.route({ name: '/slow' }, async () => { await new Promise((r) => setTimeout(r, 60)); return new Response('ok'); })(req('GET'));
    await m.route({ name: '/slow' }, () => new Response(null, { status: 204 }))(req('OPTIONS'));
    await m.flush();
    expect(requests().map((r) => r.phase).sort()).toEqual(['end', 'start']);
    expect(new Set(requests().map((r) => r.request_id)).size).toBe(1);
  });

  it('a broken collector never changes the answer', async () => {
    const m = createMonitor({ apiKey: KEY, ingestUrl: 'http://127.0.0.1:1', delivery: 'await', timeouts: { flushMs: 100, requestMs: 100 }, onWarn: () => undefined });
    const res = await m.route({ name: '/a', shape: true }, () => Response.json({ a: 1 }))(req('GET'));
    expect(await res.json()).toEqual({ a: 1 });
    const off = createMonitor({ onWarn: () => undefined });
    expect((await off.route({ name: '/a' }, () => new Response('x'))(req('GET'))).status).toBe(200);
  });
});

describe('response shapes', () => {
  it('are key names and types only, with data-like keys hidden', () => {
    const shape = shapeOfJson({ user: { email: 'a@b.com', 'a@b.com': 1, ord_99887766: 2 }, items: [{ id: 1 }] });
    expect(shape).toEqual({ family: 'json_other', keys: 'items[].id:number,user.*:number,user.email:string' });
    expect(shape.keys).toMatch(SHAPE_RE);
    expect(shapeOfJson({ error: 'x' }).family).toBe('error_key');
    expect(shapeOfJson({ message: 'x' }).family).toBe('message_key');
  });
  it('reads a clone only; a huge, endless or invalid body gives nothing and stays readable', async () => {
    const ok = Response.json({ ok: true });
    expect(await shapeOfResponse(ok)).toMatchObject({ family: 'json_other' });
    expect(await ok.json()).toEqual({ ok: true });
    expect(await shapeOfResponse(new Response('<p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))).toEqual({ family: 'html', keys: '' });
    expect(await shapeOfResponse(new Response(null, { status: 204 }))).toEqual({ family: 'empty', keys: '' });
    const big = new Response(JSON.stringify({ a: 'x'.repeat(100_000) }), { headers: { 'content-type': 'application/json' } });
    expect(await shapeOfResponse(big)).toBeUndefined();
    expect((await big.text()).length).toBeGreaterThan(100_000);
    const endless = new Response(new ReadableStream({ start() { /* never ends */ } }), { headers: { 'content-type': 'application/json' } });
    expect(await shapeOfResponse(endless)).toBeUndefined();
    expect(await shapeOfResponse(new Response('not json', { headers: { 'content-type': 'application/json' } }))).toBeUndefined();
  });
});

describe('Node adapters', () => {
  async function serve(handle: (req: NodeRequestLike & { url?: string }, res: ServerResponse) => void): Promise<string> {
    const s = createServer((q, res) => { handle(q as unknown as NodeRequestLike, res); });
    servers.push(s);
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  }
  const settle = async (n: number) => {
    for (let i = 0; i < 50 && requests().length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };

  it('express middleware uses the matched template, calls next once, and captures the shape of res.json', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const mw = m.express({ shape: true });
    let nexts = 0;
    const base = await serve((q, res) => {
      const r = res as ServerResponse & NodeResponseLike;
      r.json = (body: unknown) => { res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify(body)); return r; };
      mw(q, r, () => {
        nexts++;
        q.baseUrl = '/api';
        q.route = { path: '/users/:id' };
        (r.json as (b: unknown) => void)({ error: 'no' });
      });
    });
    const answer = await fetch(`${base}/api/users/42?key=canary`);
    expect(await answer.json()).toEqual({ error: 'no' });
    await settle(1);
    expect(nexts).toBe(1);
    expect(requests()[0]).toMatchObject({ route: '/api/users/:id', method: 'GET', status: 403, shape: { family: 'error_key', keys: 'error:string' } });
    expect(JSON.stringify(stub.records)).not.toContain('canary');
  });

  it('a caller who goes away is 499, not a failure; an unmatched path is never sent raw', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const mw = m.express();
    const base = await serve((q, res) => { mw(q, res, () => { /* never answers */ }); });
    const abort = new AbortController();
    const pending = fetch(`${base}/secret/path/canary`, { signal: abort.signal }).catch(() => 'aborted');
    await new Promise((r) => setTimeout(r, 50));
    abort.abort();
    await pending;
    await settle(1);
    expect(requests()[0]).toMatchObject({ route: 'unmatched', status: 499 });
  });

  it('nodeRoute wraps a plain (req, res) handler and returns its result', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const wrapped = m.nodeRoute({ name: '/api/legacy' }, (_q: NodeRequestLike, res: ServerResponse & NodeResponseLike) => { res.writeHead(201).end('ok'); return 'done'; });
    let returned: string | undefined;
    const base = await serve((q, res) => { returned = wrapped(q, res); });
    expect((await fetch(base, { method: 'POST' })).status).toBe(201);
    await settle(1);
    expect(returned).toBe('done');
    expect(requests()[0]).toMatchObject({ route: '/api/legacy', status: 201 });
  });

  it('route names fit the server pattern whatever is passed', () => {
    for (const name of ['/a b?x=1', 'héllo/✓', '', undefined, '/x'.repeat(200)]) expect(routeName(name)).toMatch(ROUTE_NAME_RE);
    expect(routeName('/a?token=1')).toBe('/a');
  });
});
