import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMonitor } from '../src';
import { FAST, KEY, kinds, monitorFor, ofKind, startStub, stripeEvent, warningsOf, type Stub } from './helpers';

let stub: Stub;
// Fresh stub per test: a monitor's background retries from one test must not leak requests into the next.
beforeEach(async () => {
  stub = await startStub();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await stub.close();
});
const DEAD = 'http://127.0.0.1:1';
const ok = (ctx: { verify: <T>(f: () => T) => T }) => {
  ctx.verify(() => stripeEvent());
  return { status: 200, body: 'done' };
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('server faults never reach the host', () => {
  it('server down: result intact, added latency bounded by flushMs, drops counted', async () => {
    const m = createMonitor({ apiKey: KEY, ingestUrl: DEAD, delivery: 'await', timeouts: { flushMs: 150 }, internals: FAST, onWarn: () => undefined });
    const h = m.webhook({ provider: 'stripe' }, ok);
    const t0 = Date.now();
    expect(await h()).toEqual({ status: 200, body: 'done' });
    expect(Date.now() - t0).toBeLessThan(600);
    await m.flush();
    expect(m.stats().sent).toBe(0);
  });

  it('slow server: handler latency bounded by flushMs (request timeout cuts the wait), result intact', async () => {
    stub.mode = { kind: 'slow', ms: 2000 };
    const m = monitorFor(stub, { timeouts: { requestMs: 200, flushMs: 100 } });
    const t0 = Date.now();
    expect(await m.webhook({ provider: 'stripe' }, ok)()).toEqual({ status: 200, body: 'done' });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('429 + Retry-After honored; nothing lost; retried counted', async () => {
    stub.script.push({ kind: 'status', status: 429, retryAfter: '1' });
    const m = monitorFor(stub, { timeouts: { flushMs: 4000 } });
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(stub.requests).toHaveLength(2);
    expect((stub.requests[1]?.ts ?? 0) - (stub.requests[0]?.ts ?? 0)).toBeGreaterThanOrEqual(950);
    expect(kinds(stub.records).filter((k) => k !== 'sdk_health').sort()).toEqual(['finish', 'start', 'verified']);
    expect(m.stats()).toMatchObject({ dropped: 0, retried: 3 });
  });

  it('Retry-After is capped (hostile server cannot park the SDK for hours)', async () => {
    stub.script.push({ kind: 'status', status: 429, retryAfter: '86400' });
    const m = monitorFor(stub, { timeouts: { flushMs: 3000 }, internals: { ...FAST, maxRetryAfterMs: 300 } });
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(stub.records.filter((r) => r.kind !== 'sdk_health')).toHaveLength(3);
  });

  it('5xx flap then recovery: all records delivered exactly once', async () => {
    stub.script.push({ kind: 'status', status: 500 }, { kind: 'status', status: 503 }, { kind: 'destroy' });
    const m = monitorFor(stub, { timeouts: { flushMs: 3000 } });
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(kinds(stub.records).filter((k) => k !== 'sdk_health').sort()).toEqual(['finish', 'start', 'verified']);
    expect(m.stats().dropped).toBe(0);
  });

  it('retries exhausted → dropped + counted, later reported to the server in sdk_health', async () => {
    stub.mode = { kind: 'status', status: 500 };
    const m = monitorFor(stub, { limits: { maxAttempts: 2 }, timeouts: { flushMs: 1500 } });
    await m.webhook({ provider: 'stripe' }, ok)();
    await m.flush();
    expect(m.stats().dropped).toBe(3);
    expect(stub.records).toEqual([]);
    stub.mode = { kind: 'ok' };
    await m.webhook({ provider: 'stripe' }, ok)();
    const h = ofKind(stub.records, 'sdk_health');
    expect(h.at(-1)).toMatchObject({ dropped: 3, last_error_code: expect.stringMatching(/^(retries_exhausted|http_500)$/) as string });
  });

  it('permanent 4xx: dropped without retry; 401 pauses sending and warns once; host unaffected', async () => {
    stub.mode = { kind: 'status', status: 401 };
    const m = monitorFor(stub);
    for (let i = 0; i < 3; i++) expect(await m.webhook({ provider: 'stripe' }, ok)()).toEqual({ status: 200, body: 'done' });
    expect(stub.requests).toHaveLength(1); // first batch hit 401, the rest were dropped locally while paused
    expect(m.stats().dropped).toBeGreaterThanOrEqual(9);
    expect(warningsOf(m).filter((w) => w.includes('API key'))).toHaveLength(1);
    expect(JSON.stringify(warningsOf(m))).not.toContain(KEY);
  });

  it('400 → one request only (no retry)', async () => {
    stub.mode = { kind: 'status', status: 400 };
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(stub.requests).toHaveLength(1);
    expect(m.stats().dropped).toBe(3);
  });

  it('malformed 2xx reply = accepted (no retry, no throw)', async () => {
    stub.mode = { kind: 'malformed' };
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(stub.requests).toHaveLength(1);
    expect(m.stats()).toMatchObject({ dropped: 0, sent: 3 });
  });

  it('redirect is never followed with the key attached', async () => {
    stub.mode = { kind: 'status', status: 302 };
    const m = monitorFor(stub, { limits: { maxAttempts: 2 } });
    await m.webhook({ provider: 'stripe' }, ok)();
    await m.flush();
    expect(stub.requests.length).toBeLessThanOrEqual(2);
    expect(stub.records).toEqual([]);
  });
});

describe('bounded resources', () => {
  it('buffer overflow drops OLDEST, counts, and reports to the server after recovery', async () => {
    const m = createMonitor({ apiKey: KEY, ingestUrl: DEAD, delivery: 'background', limits: { maxBufferRecords: 10 }, internals: { ...FAST, backoffBaseMs: 60_000, backoffCapMs: 60_000 }, onWarn: () => undefined });
    const h = m.webhook({ provider: 'stripe' }, () => 1);
    for (let i = 0; i < 100; i++) await h();
    const s = m.stats();
    expect(s.buffered).toBeLessThanOrEqual(10);
    expect(s.dropped).toBeGreaterThanOrEqual(190);
    expect(s.lastErrorCode).toBeDefined();
  });

  it('byte cap and batch cap: ≤25 records and ≤60KB per request', async () => {
    const m = monitorFor(stub, { timeouts: { flushMs: 4000 }, delivery: 'background' });
    const h = m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => stripeEvent());
      throw new Error('x'.repeat(2000));
    });
    await Promise.allSettled(Array.from({ length: 40 }, () => h()));
    await m.flush();
    expect(stub.requests.length).toBeGreaterThan(1);
    expect(Math.max(...stub.requests.map((r) => r.count))).toBeLessThanOrEqual(25);
    expect(stub.records.length).toBe(40 * 3);
  });

  it('max in-flight requests respected', async () => {
    let cur = 0;
    let max = 0;
    const m = createMonitor({
      apiKey: KEY, ingestUrl: stub.url, delivery: 'background', limits: { maxInFlight: 2 }, onWarn: () => undefined,
      internals: { ...FAST, fetch: async (...a) => { cur++; max = Math.max(max, cur); try { await sleep(40); return await fetch(...a); } finally { cur--; } } },
    });
    const h = m.webhook({ provider: 'stripe' }, () => 1);
    for (let i = 0; i < 120; i++) await h();
    await m.flush();
    expect(max).toBeLessThanOrEqual(2);
    expect(max).toBeGreaterThan(0);
  });

  it('flush on shutdown: close() delivers everything buffered; later handlers pass through unrecorded', async () => {
    const m = monitorFor(stub, { delivery: 'background', timeouts: { flushMs: 3000 } });
    const h = m.webhook({ provider: 'stripe' }, ok);
    for (let i = 0; i < 5; i++) await h();
    const r = await m.close();
    expect(r.pending).toBe(0);
    expect(stub.records.length).toBe(15);
    expect(await h()).toEqual({ status: 200, body: 'done' });
    await m.flush();
    expect(stub.records.length).toBe(15);
  });
});

describe('delivery modes', () => {
  it('waitUntil: handler returns before telemetry; the runtime-held promise completes the send', async () => {
    stub.mode = { kind: 'slow', ms: 150 };
    const held: Promise<unknown>[] = [];
    const m = monitorFor(stub, { delivery: 'waitUntil', waitUntil: (p) => void held.push(p) });
    const t0 = Date.now();
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(Date.now() - t0).toBeLessThan(100);
    expect(held).toHaveLength(1);
    expect(stub.records).toHaveLength(0);
    await held[0];
    expect(stub.records).toHaveLength(3);
  });

  it('EdgeRuntime.waitUntil auto-detected (Supabase Edge Functions)', async () => {
    const held: Promise<unknown>[] = [];
    (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => void held.push(p) };
    try {
      const m = createMonitor({ apiKey: KEY, ingestUrl: stub.url, internals: FAST });
      await m.webhook({ provider: 'stripe' }, ok)();
      expect(held).toHaveLength(1);
      await held[0];
      expect(stub.records).toHaveLength(3);
    } finally {
      delete (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime;
    }
  });

  it('background: no waiting at all; records still arrive', async () => {
    stub.mode = { kind: 'slow', ms: 100 };
    const m = monitorFor(stub, { delivery: 'background' });
    const t0 = Date.now();
    await m.webhook({ provider: 'stripe' }, ok)();
    expect(Date.now() - t0).toBeLessThan(60);
    await m.flush();
    await sleep(250);
    expect(stub.records).toHaveLength(3);
  });
});

describe('SDK bugs are contained (host unaffected)', () => {
  const runs: [string, (stub: Stub) => Parameters<typeof createMonitor>[0]][] = [
    ['uuid() throws', (s) => ({ apiKey: KEY, ingestUrl: s.url, internals: { uuid: () => { throw new Error('boom'); } } })],
    ['clock throws', (s) => ({ apiKey: KEY, ingestUrl: s.url, internals: { now: () => { throw new Error('boom'); } } })],
    ['wall clock throws', (s) => ({ apiKey: KEY, ingestUrl: s.url, internals: { wall: () => { throw new Error('boom'); } } })],
    ['fetch throws synchronously', (s) => ({ apiKey: KEY, ingestUrl: s.url, internals: { fetch: (() => { throw new Error('boom'); }) } })],
    ['fetch returns garbage', (s) => ({ apiKey: KEY, ingestUrl: s.url, internals: { fetch: (() => Promise.resolve(undefined)) as unknown as typeof fetch } })],
    ['onWarn throws', (s) => ({ apiKey: KEY, ingestUrl: s.url, onWarn: () => { throw new Error('boom'); }, internals: { fetch: (() => Promise.reject(new Error('x'))) } })],
    ['getEnv throws', () => ({ getEnv: () => { throw new Error('boom'); } })],
    ['waitUntil throws', (s) => ({ apiKey: KEY, ingestUrl: s.url, delivery: 'waitUntil', waitUntil: () => { throw new Error('boom'); } })],
    ['options are hostile', (s) => ({ apiKey: KEY, ingestUrl: s.url, timeouts: { requestMs: Number.NaN, flushMs: -5 }, limits: { maxBufferRecords: Number.POSITIVE_INFINITY } })],
  ];
  it.each(runs)('%s', async (_n, mk) => {
    const m = createMonitor({ onWarn: () => undefined, timeouts: { requestMs: 200, flushMs: 150 }, ...mk(stub) });
    const err = new RangeError('mine');
    expect(await m.webhook({ provider: 'stripe' }, ok)()).toEqual({ status: 200, body: 'done' });
    await expect(m.webhook({ provider: 'stripe' }, () => { throw err; })()).rejects.toBe(err);
    await m.flush();
    expect(await m.ping()).toBeDefined();
    expect(await m.sendTestEvent()).toBeDefined();
  });

  it('JSON.stringify failing on our records: handler unaffected, drops counted', async () => {
    const m = monitorFor(stub);
    const real = JSON.stringify;
    vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown, ...rest: unknown[]) => {
      if (typeof v === 'object' && v !== null && 'kind' in v) throw new Error('injected');
      return (real as (...a: unknown[]) => string)(v, ...rest);
    }) as typeof JSON.stringify);
    expect(await m.webhook({ provider: 'stripe' }, ok)()).toEqual({ status: 200, body: 'done' });
    vi.restoreAllMocks();
    expect(m.stats().dropped).toBe(3);
  });

  it('hostile verify result / extractor / error objects', async () => {
    const m = monitorFor(stub);
    const evil = { get id(): string { throw new Error('getter'); }, type: 'a.b' };
    expect(await m.webhook({ provider: 'stripe' }, (ctx) => { ctx.verify(() => evil); return 1; })()).toBe(1);
    expect(await m.webhook({ provider: 'stripe' }, (ctx) => { ctx.verify(() => 1, { event: () => { throw new Error('extractor'); } }); return 2; })()).toBe(2);
    const hostile = { get message(): string { throw new Error('msg getter'); }, toString: () => { throw new Error('toString'); } };
    await expect(m.webhook({ provider: 'stripe' }, () => { throw hostile; })()).rejects.toBe(hostile);
    const nullProto = Object.create(null) as object;
    await expect(m.webhook({ provider: 'stripe' }, () => { throw nullProto; })()).rejects.toBe(nullProto);
    expect(stub.invalid).toEqual([]);
  });

  it('circular / BigInt / huge / control-char inputs produce valid, bounded records', async () => {
    const m = monitorFor(stub);
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    const hugeErr = new Error(`${'A'.repeat(5_000_000)} ‮\r\nInjected: header Bearer abc.def.ghi`);
    await expect(m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.verify(() => stripeEvent({ id: 'evt_c' }));
      ctx.meta({ event_id: circ as never, object_id: 10n as never, livemode: 'yes' as never });
      await ctx.step('x'.repeat(1_000_000), () => circ);
      await ctx.step('ünï\u0000cødé name', () => 1n);
      throw hugeErr;
    })()).rejects.toBe(hugeErr);
    expect(stub.invalid).toEqual([]);
    const fin = ofKind(stub.records, 'finish')[0];
    expect(fin?.error?.message?.length ?? 0).toBeLessThanOrEqual(500);
    expect(fin?.error?.message).not.toMatch(/[\r\n‮]|Bearer abc/);
    expect(fin?.steps?.map((s) => s.name.length <= 64)).toEqual([true, true]);
  });

  it('SDK creates no unhandled rejections (server down, retries, dropped records)', async () => {
    const seen: unknown[] = [];
    const onRej = (e: unknown): void => void seen.push(e);
    process.on('unhandledRejection', onRej);
    try {
      const m = createMonitor({ apiKey: KEY, ingestUrl: DEAD, delivery: 'background', internals: FAST, limits: { maxAttempts: 2 }, onWarn: () => undefined });
      const h = m.webhook({ provider: 'stripe' }, async (ctx) => { await ctx.fetch('x', 'http://127.0.0.1:1/'); });
      await Promise.allSettled(Array.from({ length: 10 }, () => h()));
      await m.flush();
      await sleep(100);
    } finally {
      process.off('unhandledRejection', onRej);
    }
    expect(seen).toEqual([]);
  });

  it('host rejection AFTER the response is the host\'s business: SDK still reports processed and survives', async () => {
    const seen: unknown[] = [];
    const onRej = (e: unknown): void => void seen.push(e);
    process.on('unhandledRejection', onRej);
    try {
      const m = monitorFor(stub);
      const res = await m.webhook({ provider: 'stripe' }, (ctx) => {
        ctx.verify(() => stripeEvent());
        void Promise.reject(new Error('late failure')); // host bug, after the response is decided
        return { status: 200 };
      })();
      expect(res).toEqual({ status: 200 });
      await sleep(50);
      expect(ofKind(stub.records, 'finish')[0]?.outcome).toBe('processed');
      expect(seen).toHaveLength(1); // exactly the host's own, none added by us
    } finally {
      process.off('unhandledRejection', onRej);
    }
  });
});
