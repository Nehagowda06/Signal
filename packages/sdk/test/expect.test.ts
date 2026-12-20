import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExpectRecord } from '@signal/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { judge } from '../src/expect';
import { monitorFor, startStub, stripeEvent, type Stub } from './helpers';

// P4.4 reply checks and P4.6 provider adapters.
let stub: Stub | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await stub?.close();
  stub = undefined;
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); })));
});
const verdicts = (): ExpectRecord[] => (stub?.records ?? []).filter((r): r is ExpectRecord => r.kind === 'expect');
async function api(status: number, type: string, body: string): Promise<string> {
  const s = createServer((_q, res) => { res.writeHead(status, { 'content-type': type }).end(body); });
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/rates?key=canary`;
}

describe('judge', () => {
  const shape = { id: 'string', 'data.items[].price': 'number' } as const;
  it('matches extra fields and an empty list, and names only the key paths that are wrong', async () => {
    expect(await judge(Response.json({ id: 'a', data: { items: [] }, added: 1 }), { shape })).toEqual({ result: 'match', reasons: [], missing: [], extra: [] });
    const v = await judge(Response.json({ identifier: 'canary', data: { items: [{ price: '9' }] } }), { shape });
    expect(v).toEqual({ result: 'mismatch', reasons: ['shape'], missing: ['id', 'data.items[].price'], extra: ['identifier'] });
  });
  it('flags status, content type and a failed call; says nothing when the body cannot be judged', async () => {
    expect(await judge(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }), { contentType: 'json' })).toMatchObject({ result: 'mismatch', reasons: ['content_type'] });
    expect(await judge(new Response(null, { status: 503 }), {})).toMatchObject({ reasons: ['status'] });
    expect(await judge(new Response(null, { status: 404 }), { status: [200, 404] })).toMatchObject({ result: 'match' });
    expect(await judge(undefined, {})).toMatchObject({ reasons: ['network'] });
    expect(await judge(Response.json({ x: 'y'.repeat(100_000) }), { shape })).toBeUndefined();
  });
});

describe('fetch with expect', () => {
  it('monitor.fetch returns the reply readable and reports a verdict with no value, path or query', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const res = await m.fetch('Rates API', await api(200, 'application/json', '{"rate":"canary"}'), {}, { expect: { shape: { rate: 'number' } } });
    expect(await res.json()).toEqual({ rate: 'canary' });
    await m.flush();
    expect(verdicts()).toHaveLength(1);
    expect(verdicts()[0]).toMatchObject({ label: 'rates_api', host: '127.0.0.1', result: 'mismatch', status: 200, content_class: 'json', missing: ['rate'] });
    expect(JSON.stringify(stub.records)).not.toContain('canary');
    expect(stub.invalid).toEqual([]);
  });
  it('without expect nothing extra is sent; inside a handler the verdict travels with the run', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const url = await api(200, 'text/html', '<p>maintenance</p>');
    await m.fetch('a', url);
    await m.webhook({ provider: 'stripe' }, async (ctx) => { await ctx.fetch('rates', url, {}, { expect: { contentType: 'json' } }); })();
    await m.flush();
    expect(verdicts().map((v) => [v.label, v.content_class, v.reasons])).toEqual([['rates', 'html', ['content_type']]]);
  });
  it('an unreachable API reports a network mismatch and rethrows the original error', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    await expect(m.fetch('down', 'http://127.0.0.1:1/', {}, { expect: {} })).rejects.toBeInstanceOf(TypeError);
    await m.flush();
    expect(verdicts()[0]).toMatchObject({ label: 'down', result: 'mismatch', reasons: ['network'] });
  });
});

describe('provider adapter', () => {
  it('reads identity for a custom provider without any change to the SDK; a broken adapter costs only the identity', async () => {
    stub = await startStub();
    const m = monitorFor(stub);
    const paddle = { id: 'custom:paddle' as const, extractMeta: (v: unknown) => ({ event_id: (v as { event_id: string }).event_id, event_type: 'transaction.paid' }) };
    await m.webhook({ provider: 'stripe', adapter: paddle }, (ctx) => { ctx.verify(() => ({ event_id: 'ntf_1' })); })();
    await m.webhook({ provider: 'stripe', adapter: { id: 'custom:broken', extractMeta: () => { throw new Error('x'); } } }, (ctx) => { ctx.verify(() => stripeEvent()); })();
    await m.flush();
    const verified = stub.records.filter((r) => r.kind === 'verified');
    expect(verified).toEqual([expect.objectContaining({ provider: 'custom:paddle', event_id: 'ntf_1', event_type: 'transaction.paid' })]);
    expect(stub.records.filter((r) => r.kind === 'finish').map((r) => r.provider).sort()).toEqual(['custom:broken', 'custom:paddle']);
  });
});
