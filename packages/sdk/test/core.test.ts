import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor } from '../src';
import { KEY, kinds, monitorFor, ofKind, startStub, stripeEvent, warningsOf, type Stub } from './helpers';

let stub: Stub;
beforeAll(async () => {
  stub = await startStub();
});
afterAll(async () => {
  await stub.close();
});
const reset = (): void => {
  stub.records.length = 0;
  stub.requests.length = 0;
  stub.invalid.length = 0;
  stub.stripped = 0;
  stub.script.length = 0;
  stub.mode = { kind: 'ok' };
};

describe('webhook wrapper', () => {
  it('happy path: verify → step → fetch → returns handler result; records are contract-valid with zero stripped fields', async () => {
    reset();
    // earlyStartMs far out: this checks the one-batch path. On a busy machine the handler can pass the 250 ms default, and the
    // SDK then (correctly) sends `start` on its own, so there are two requests.
    const m = monitorFor(stub, { release: 'v1.2.3', deployEnv: 'production', timeouts: { earlyStartMs: 10_000 } });
    const handler = m.webhook({ provider: 'stripe' }, async (ctx, req: { body: string }) => {
      const ev = ctx.verify(() => stripeEvent());
      await ctx.step('update_subscription', () => [1, 2, 3]);
      const res = await ctx.fetch('stripe api', `${stub.url}/v1/ping?secret=abc#frag`, { method: 'POST' });
      expect(res.status).toBe(200);
      return { status: 200, ok: ev.id, echo: req.body };
    });
    const out = await handler({ body: 'raw' });
    expect(out).toEqual({ status: 200, ok: 'evt_1Abc', echo: 'raw' });
    expect(stub.invalid).toEqual([]);
    expect(stub.stripped).toBe(0);
    expect(kinds(stub.records).sort()).toEqual(['call', 'finish', 'start', 'verified']);
    const [start] = ofKind(stub.records, 'start');
    expect(start).toMatchObject({ provider: 'stripe', release: 'v1.2.3', deploy_env: 'production' });
    expect(start?.sdk?.version).toBe('0.1.0');
    expect(ofKind(stub.records, 'verified')[0]).toMatchObject({ event_id: 'evt_1Abc', event_type: 'invoice.paid', livemode: false, object_type: 'invoice', object_id: 'in_123' });
    const [fin] = ofKind(stub.records, 'finish');
    expect(fin).toMatchObject({ outcome: 'processed', signature: 'valid', http_status_returned: 200 });
    expect(fin?.steps).toEqual([expect.objectContaining({ name: 'update_subscription', ok: true, rows: 3 })]);
    const [call] = ofKind(stub.records, 'call');
    expect(call).toMatchObject({ seq: 0, method: 'POST', host: '127.0.0.1', status: 200, timeout_set: false, outcome: 'ok', content_class: 'json', label: 'stripe_api' });
    expect(JSON.stringify(stub.records)).not.toMatch(/secret=abc|frag|\/v1\/ping/); // host only: never path/query
    expect(stub.requests.filter((r) => r.auth !== undefined).map((r) => r.auth)).toEqual([`Bearer ${KEY}`]);
  });

  it('handler throws: ORIGINAL error identity preserved, outcome failed, message scrubbed', async () => {
    reset();
    const m = monitorFor(stub);
    const boom = Object.assign(new TypeError(`db down ${['sk', 'live', 'CANARY1234567890abcdefgh'].join('_')} Bearer tok.en.value`), { code: 'ECONNRESET' });
    const h = m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => stripeEvent());
      throw boom;
    });
    await expect(h()).rejects.toBe(boom);
    const [fin] = ofKind(stub.records, 'finish');
    expect(fin).toMatchObject({ outcome: 'failed', error: { class: 'TypeError', code: 'econnreset' } });
    expect(JSON.stringify(stub.records)).not.toMatch(/CANARY|tok\.en/);
  });

  it.each([['string', 'plain string'], ['object', { a: 1 }], ['null', null], ['undefined', undefined], ['number', 42]])('non-Error throw (%s) is rethrown as-is and reported', async (_n, thrown) => {
    reset();
    const m = monitorFor(stub);
    const h = m.webhook({ provider: 'github' }, () => {
      throw thrown;
    });
    await expect(h()).rejects.toBe(thrown);
    expect(ofKind(stub.records, 'finish')[0]).toMatchObject({ outcome: 'failed', error: { class: 'NonError' } });
  });

  it('verify failure → reject record, same error rethrown, no finish (stays rejected), no event link', async () => {
    reset();
    const m = monitorFor(stub);
    const sigErr = Object.assign(new Error('No signatures found matching the expected signature'), { name: 'StripeSignatureVerificationError' });
    const h = m.webhook({ provider: 'stripe' }, async (ctx) => {
      await ctx.verify(() => Promise.reject(sigErr));
    });
    await expect(h()).rejects.toBe(sigErr);
    expect(kinds(stub.records).sort()).toEqual(['reject', 'start']);
    expect(ofKind(stub.records, 'reject')[0]?.reason).toBe('stripesignatureverificationerror');
  });

  it('a recognised verifier error travels as a reason code, never as text', async () => {
    reset();
    const m = monitorFor(stub);
    const err = Object.assign(new Error('No stripe-signature header value was provided.'), { name: 'StripeSignatureVerificationError' });
    const h = m.webhook({ provider: 'stripe' }, async (ctx) => {
      await ctx.verify(() => Promise.reject(err));
    });
    await expect(h()).rejects.toBe(err);
    expect(ofKind(stub.records, 'reject')[0]?.reason).toBe('sig_missing_header');
    expect(JSON.stringify(stub.records)).not.toContain('stripe-signature header');
  });

  it('async verify success + sync verify success both link identity', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      await ctx.verify(() => Promise.resolve(stripeEvent({ id: 'evt_async' })));
    })();
    expect(ofKind(stub.records, 'verified')[0]?.event_id).toBe('evt_async');
  });

  it('no verify call → no signature claim (server stores not_checked → security finding)', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, () => ({ status: 200 }))();
    expect(kinds(stub.records).sort()).toEqual(['finish', 'start']);
    expect(ofKind(stub.records, 'finish')[0]?.signature).toBeUndefined();
  });

  it('custom event extractor, ctx.meta fills gaps (first value wins), meta before verify is ignored with a warning', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'resend' }, async (ctx) => {
      ctx.meta({ event_id: 'ignored_before_verify', event_type: 'x.y' });
      ctx.verify(() => ({ svix: 'msg_9', kind: 'email.sent' }), { event: (v) => ({ event_id: v.svix, event_type: v.kind }) });
      ctx.meta({ event_id: 'other', object_id: 'em_1', object_type: 'email' });
    })();
    const v = ofKind(stub.records, 'verified');
    expect(v[0]).toMatchObject({ event_id: 'msg_9', event_type: 'email.sent' });
    expect(v.at(-1)).toMatchObject({ event_id: 'msg_9', object_id: 'em_1', object_type: 'email' });
    expect(warningsOf(m).join()).toContain('ctx.meta()');
  });

  it('verified event with unusable id/type → signature valid on finish, no event link, warning', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => ({ id: 'has spaces & junk', type: 'UPPER' }));
    })();
    expect(kinds(stub.records)).not.toContain('verified');
    expect(ofKind(stub.records, 'finish')[0]?.signature).toBe('valid');
    expect(warningsOf(m).join()).toContain('no event id/type');
  });

  it('skippedDuplicate → skipped_duplicate; status >= 400 returned → failed with http_<status>; synthetic via meta', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => stripeEvent());
      ctx.skippedDuplicate();
    })();
    await m.webhook({ provider: 'stripe' }, () => ({ status: 500 }))();
    await m.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.verify(() => stripeEvent({ id: 'evt_s' }));
      ctx.meta({ synthetic: true });
    })();
    const fins = ofKind(stub.records, 'finish');
    expect(fins.map((f) => f.outcome)).toEqual(['skipped_duplicate', 'failed', 'processed']);
    expect(fins[1]).toMatchObject({ http_status_returned: 500, error: { code: 'http_500' } });
    expect(ofKind(stub.records, 'start').some((s) => s.synthetic === true)).toBe(true);
  });

  it('step: failure rethrows original, records ok=false + code; >20 steps counted as dropped', async () => {
    reset();
    const m = monitorFor(stub);
    const err = Object.assign(new Error('x'), { code: 'PGRST301' });
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      await expect(ctx.step('Write DB!', () => Promise.reject(err))).rejects.toBe(err);
      for (let i = 0; i < 25; i++) await ctx.step(`s${i}`, () => i);
    })();
    const steps = ofKind(stub.records, 'finish')[0]?.steps ?? [];
    expect(steps).toHaveLength(20);
    expect(steps[0]).toMatchObject({ name: 'write_db_', ok: false, code: 'pgrst301' });
    expect(m.stats().dropped).toBeGreaterThanOrEqual(6);
  });

  it('ctx.fetch: error classification, timeout opt-in reports timeout_set, response untouched (body unread)', async () => {
    reset();
    const m = monitorFor(stub);
    const slow = await startStub();
    slow.mode = { kind: 'slow', ms: 300 };
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      const res = await ctx.fetch('ok', `${stub.url}/v1/ping`, undefined);
      expect(res.bodyUsed).toBe(false);
      await expect(ctx.fetch('slow', `${slow.url}/x`, { method: 'GET' }, { timeoutMs: 50 })).rejects.toThrow();
      await expect(ctx.fetch('refused', 'http://127.0.0.1:1/x')).rejects.toThrow();
      const ac = new AbortController();
      const p = ctx.fetch('aborted', `${slow.url}/x`, { signal: ac.signal });
      ac.abort();
      await expect(p).rejects.toThrow();
    })();
    await slow.close();
    const calls = ofKind(stub.records, 'call').sort((a, b) => a.seq - b.seq);
    expect(calls.map((c) => [c.label, c.outcome, c.timeout_set])).toEqual([
      ['ok', 'ok', false], ['slow', 'timeout', true], ['refused', 'network', false], ['aborted', 'aborted', true],
    ]);
  });

  it('double-wrapped handler: both deliveries recorded, original error identity intact, no crash', async () => {
    reset();
    const m = monitorFor(stub);
    const err = new Error('inner');
    const inner = m.webhook({ provider: 'stripe' }, () => {
      throw err;
    });
    const outer = m.webhook({ provider: 'stripe' }, async () => inner());
    await expect(outer()).rejects.toBe(err);
    expect(ofKind(stub.records, 'finish')).toHaveLength(2);
  });

  it('never reads/clones the request body', async () => {
    reset();
    const m = monitorFor(stub);
    const req = new Request('http://example.com/hook', { method: 'POST', body: 'payload' });
    await m.webhook({ provider: 'stripe' }, (ctx, r: Request) => {
      ctx.verify(() => stripeEvent());
      return new Response('ok', { status: 200, headers: { 'x-url': r.url } });
    })(req);
    expect(req.bodyUsed).toBe(false);
  });
});

describe('wrapped handler shape', () => {
  // Hosts read a function's parameter count: Deno.serve passes the request only if one is declared, Express treats four as an error handler.
  it('declares the handler\'s own parameters minus ctx, and always at least one', () => {
    for (const m of [monitorFor(stub), createMonitor({})]) {
      const wrap = (h: (...args: never[]) => unknown): number => m.webhook({ provider: 'stripe' }, h).length;
      expect([wrap((_ctx: never) => 0), wrap((_ctx: never, _req: never) => 0), wrap((_ctx: never, _a: never, _b: never, _c: never) => 0)]).toEqual([1, 1, 3]);
    }
  });
});

describe('config guards (fail-open: disabled monitor = pure passthrough)', () => {
  const cases: [string, Parameters<typeof createMonitor>[0]][] = [
    ['no key', { ingestUrl: 'https://x.example.com' }],
    ['malformed key', { apiKey: 'sk_live_nope', ingestUrl: 'https://x.example.com' }],
    ['http non-local url', { apiKey: KEY, ingestUrl: 'http://example.com' }],
    ['url with credentials', { apiKey: KEY, ingestUrl: 'https://u:p@example.com' }],
    ['no url', { apiKey: KEY }],
    ['garbage url', { apiKey: KEY, ingestUrl: 'not a url' }],
  ];
  it.each(cases)('%s → disabled, handler runs untouched, original error preserved', async (_n, opts) => {
    const warns: string[] = [];
    const m = createMonitor({ ...opts, onWarn: (w) => warns.push(w) });
    expect(m.enabled).toBe(false);
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns)).not.toContain(KEY);
    const err = new Error('x');
    expect(await m.webhook({ provider: 'stripe' }, (ctx) => ctx.verify(() => 7))()).toBe(7);
    await expect(m.webhook({ provider: 'stripe' }, () => Promise.reject(err))()).rejects.toBe(err);
    expect(await m.ping()).toEqual({ ok: false, error: 'disabled' });
  });

  it('key and URL come from getEnv (no process access in the SDK)', async () => {
    const env: Record<string, string> = { SIGNAL_API_KEY: KEY, SIGNAL_INGEST_URL: stub.url, SIGNAL_RELEASE: 'r9' };
    const m = createMonitor({ getEnv: (n) => env[n], delivery: 'await' });
    expect(m.enabled).toBe(true);
    expect((await m.ping()).environment).toBe('test');
  });

  it('browser (document exists) → disabled + one warning, key never logged', () => {
    (globalThis as { document?: unknown }).document = {};
    try {
      const warns: string[] = [];
      const m = createMonitor({ apiKey: KEY, ingestUrl: stub.url, onWarn: (w) => warns.push(w) });
      expect(m.enabled).toBe(false);
      expect(warns.join()).toContain('browser');
      expect(warns.join()).not.toContain(KEY);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it('invalid provider → unmonitored passthrough + warning', async () => {
    const warns: string[] = [];
    const m = createMonitor({ apiKey: KEY, ingestUrl: stub.url, onWarn: (w) => warns.push(w) });
    expect(await m.webhook({ provider: 'paypal' as never }, () => 5)()).toBe(5);
    expect(warns.join()).toContain('invalid provider');
  });
});

describe('ping + test event + stats', () => {
  it('ping reports environment; auth failure and unreachable server are stable errors, never throw', async () => {
    reset();
    const m = monitorFor(stub);
    expect(await m.ping()).toEqual({ ok: true, environment: 'test' });
    stub.script.push({ kind: 'status', status: 401 });
    expect(await m.ping()).toEqual({ ok: false, error: 'auth' });
    stub.script.push({ kind: 'status', status: 503 });
    expect(await m.ping()).toEqual({ ok: false, error: 'http_503' });
    const dead = createMonitor({ apiKey: KEY, ingestUrl: 'http://127.0.0.1:1' });
    expect(await dead.ping()).toEqual({ ok: false, error: 'network' });
  });

  it('sendTestEvent: synthetic start + processed finish accepted; ok=false when the server is down', async () => {
    reset();
    const m = monitorFor(stub);
    const r = await m.sendTestEvent();
    expect(r.ok).toBe(true);
    expect(ofKind(stub.records, 'start')[0]).toMatchObject({ delivery_id: r.deliveryId, provider: 'custom:signal-test', synthetic: true });
    expect(ofKind(stub.records, 'finish')[0]).toMatchObject({ outcome: 'processed' });
    const down = createMonitor({ apiKey: KEY, ingestUrl: 'http://127.0.0.1:1', timeouts: { requestMs: 200, flushMs: 100 }, internals: { backoffBaseMs: 5, backoffCapMs: 10 } });
    expect((await down.sendTestEvent()).ok).toBe(false);
  });
});
