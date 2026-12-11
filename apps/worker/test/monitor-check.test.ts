import { describe, expect, it } from 'vitest';
import type { DueMonitor } from '@signal/db';
import { runCheck } from '../src/monitor/check';
import { HostLimiter } from '../src/monitor/host-limiter';
import type { FetchOutcome, FetchRequest, SafeFetch } from '../src/monitor/safe-fetch';

const mon = (o: Partial<DueMonitor> = {}): DueMonitor => ({
  id: 'm1', projectId: 'p1', environmentId: 'e1', url: 'https://api.example.com/health', host: 'api.example.com', timeoutMs: 5000,
  expectedStatus: [{ from: 200, to: 299 }], latencyThresholdMs: null, assertions: [], configVersion: 1, leaseId: 'l1', ...o,
});
const ok = (o: Partial<Extract<FetchOutcome, { ok: true }>> = {}): FetchOutcome => ({ ok: true, status: 200, ms: 50, bytes: 2, redirects: 0, body: Buffer.from('{}'), encoded: false, ...o });
const stub = (r: FetchOutcome): SafeFetch & { calls: FetchRequest[] } => {
  const calls: FetchRequest[] = [];
  const f = ((req: FetchRequest) => { calls.push(req); return Promise.resolve(r); }) as SafeFetch & { calls: FetchRequest[] };
  f.calls = calls;
  return f;
};
const json = (v: unknown): FetchOutcome => ok({ body: Buffer.from(JSON.stringify(v)), bytes: JSON.stringify(v).length });

describe('runCheck: judgement', () => {
  it('pass: status in range, no assertions → body NOT requested', async () => {
    const f = stub(ok({ body: null }));
    expect(await runCheck(mon(), f)).toMatchObject({ class: 'pass', status: 200, errorCode: null });
    expect(f.calls[0]).toMatchObject({ url: 'https://api.example.com/health', readBody: false, totalMs: 5000 });
  });
  it('status outside the expected set/range → fail status_mismatch (status kept as evidence)', async () => {
    expect(await runCheck(mon(), stub(ok({ status: 503 })))).toMatchObject({ class: 'fail', errorCode: 'status_mismatch', status: 503 });
    expect(await runCheck(mon({ expectedStatus: [{ from: 200, to: 200 }, { from: 401, to: 401 }] }), stub(ok({ status: 401 })))).toMatchObject({ class: 'pass' });
  });
  it('latency over the threshold → fail slow (with and without assertions)', async () => {
    expect(await runCheck(mon({ latencyThresholdMs: 100 }), stub(ok({ ms: 101 })))).toMatchObject({ class: 'fail', errorCode: 'slow', ms: 101 });
    expect(await runCheck(mon({ latencyThresholdMs: 100 }), stub(ok({ ms: 100 })))).toMatchObject({ class: 'pass' });
    const a = mon({ latencyThresholdMs: 10, assertions: [{ path: 'ok', op: 'eq', value: true }] });
    expect(await runCheck(a, stub({ ...json({ ok: true }), ms: 99 }))).toMatchObject({ class: 'fail', errorCode: 'slow' });
  });
  it('assertions: body requested; all pass → pass; any fail → fail assertion_failed with per-assertion results (small, scrubbed)', async () => {
    const a = mon({ assertions: [{ path: 'status', op: 'eq', value: 'ok' }, { path: 'db.up', op: 'eq', value: true }] });
    const f = stub(json({ status: 'ok', db: { up: true } }));
    expect(await runCheck(a, f)).toMatchObject({ class: 'pass', assertions: [{ i: 0, ok: true }, { i: 1, ok: true }] });
    expect(f.calls[0]?.readBody).toBe(true);
    const bad = await runCheck(a, stub(json({ status: 'ok', db: { up: false } })));
    expect(bad).toMatchObject({ class: 'fail', errorCode: 'assertion_failed', assertions: [{ i: 0, ok: true }, { i: 1, ok: false, actual: 'false' }] });
  });
  it('not JSON / compressed / empty body with assertions → fail bad_json', async () => {
    const a = mon({ assertions: [{ path: 'a', op: 'exists' }] });
    for (const r of [ok({ body: Buffer.from('<html>') }), ok({ body: Buffer.from('{}'), encoded: true }), ok({ body: null })]) {
      expect(await runCheck(a, stub(r))).toMatchObject({ class: 'fail', errorCode: 'bad_json' });
    }
  });
  it('a bad status wins over assertions (not evaluated)', async () => {
    const a = mon({ assertions: [{ path: 'a', op: 'exists' }] });
    expect(await runCheck(a, stub({ ...json({ a: 1 }), status: 500 }))).toMatchObject({ class: 'fail', errorCode: 'status_mismatch', assertions: [] });
  });
});

describe('runCheck: fetch failures → classes (I11: ours vs theirs)', () => {
  const failure = (code: Extract<FetchOutcome, { ok: false }>['code']): FetchOutcome => ({ ok: false, code, ms: 12, status: null });
  it.each(['dns_fail', 'connect_fail', 'tls_fail', 'timeout', 'too_large', 'too_many_redirects', 'bad_json'] as const)('%s → fail (the target\'s problem)', async (code) => {
    expect(await runCheck(mon(), stub(failure(code)))).toMatchObject({ class: 'fail', errorCode: code, ms: 12 });
  });
  it('blocked_target → its own class: not judged, never an outage', async () => {
    expect(await runCheck(mon(), stub(failure('blocked_target')))).toMatchObject({ class: 'blocked_target', errorCode: 'blocked_target' });
  });
  it('resolver down → internal_error (OUR fault: never alerts a customer)', async () => {
    expect(await runCheck(mon(), stub(failure('dns_unavailable')))).toMatchObject({ class: 'internal_error', errorCode: 'dns_unavailable' });
  });
});

describe('HostLimiter (per-target cap across projects)', () => {
  it('at most N concurrent per host; others wait FIFO; different hosts independent', async () => {
    const l = new HostLimiter(2);
    const a = await l.acquire('h', 1000);
    const b = await l.acquire('h', 1000);
    expect(l.active('h')).toBe(2);
    const order: string[] = [];
    const c = l.acquire('h', 1000).then((r) => { order.push('c'); return r; });
    const d = l.acquire('h', 1000).then((r) => { order.push('d'); return r; });
    const other = await l.acquire('other', 1000);
    expect(other).not.toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([]);
    a?.();
    const rc = await c;
    expect(order).toEqual(['c']);
    expect(l.active('h')).toBe(2); // slot handed over
    b?.();
    const rd = await d;
    expect(order).toEqual(['c', 'd']);
    rc?.();
    rd?.();
    other?.();
    expect(l.size).toBe(0); // no leak
  });
  it('waiting is bounded: null after waitMs; double release is harmless', async () => {
    const l = new HostLimiter(1);
    const a = await l.acquire('h', 50);
    const t0 = Date.now();
    expect(await l.acquire('h', 60)).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    a?.();
    a?.();
    expect(l.active('h')).toBe(0);
    const b = await l.acquire('h', 50);
    expect(b).not.toBeNull();
    expect(l.active('h')).toBe(1);
  });
});
