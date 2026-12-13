import { CONFIG_NAME_RE } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor } from '../src';
import { ENV_NAME_RE } from '../src/util';
import { kinds, monitorFor, ofKind, startStub, stripeEvent, warningsOf, type Stub } from './helpers';

// P2.5: monitor.edge(...) (Request-first webhook wrapper) and monitor.requireEnv(...) (names only).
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
const req = (body = 'raw-body'): Request => new Request('http://localhost/fn', { method: 'POST', body });

describe('edge()', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('a %s request is not a webhook: the handler runs, nothing is reported', async (method) => {
    reset();
    const m = monitorFor(stub);
    const response = new Response('bad signature', { status: 400 });
    const out = await m.edge({ provider: 'stripe' }, (_request, ctx) => {
      expect(() => ctx.verify(() => { throw new Error('No signatures found matching the expected signature'); })).toThrow();
      return response;
    })(new Request('http://localhost/fn', { method }));
    await m.close();
    expect(out).toBe(response);
    expect(stub.records).toEqual([]);
  });

  it('returns the handler\'s Response object untouched, hands over request + ctx + extra args, records the delivery', async () => {
    reset();
    const m = monitorFor(stub);
    const response = new Response('ok', { status: 200 });
    const serve = m.edge({ provider: 'stripe' }, async (request, ctx, extra: string) => {
      ctx.verify(() => stripeEvent());
      await ctx.step('apply_payment', () => 1);
      expect(extra).toBe('x');
      expect(request.method).toBe('POST');
      return response;
    });
    const r = req();
    const out = await serve(r, 'x');
    expect(out).toBe(response); // same object, not a copy
    expect(r.bodyUsed).toBe(false); // never read or cloned
    expect(stub.invalid).toEqual([]);
    expect(kinds(stub.records).sort()).toEqual(['finish', 'start', 'verified']);
    expect(ofKind(stub.records, 'finish')[0]).toMatchObject({ outcome: 'processed', signature: 'valid', http_status_returned: 200, steps: [expect.objectContaining({ name: 'apply_payment', ok: true })] });
  });

  it('a Response with status >= 400 is a failed delivery with that status; the Response is still returned as it was', async () => {
    reset();
    const m = monitorFor(stub);
    const response = new Response('nope', { status: 500 });
    const out = await m.edge({ provider: 'stripe' }, () => response)(req());
    expect(out).toBe(response);
    expect(ofKind(stub.records, 'finish')[0]).toMatchObject({ outcome: 'failed', http_status_returned: 500, error: { code: 'http_500' } });
  });

  it.each([
    ['an Error thrown', () => { throw new TypeError('db down'); }],
    ['a rejected promise', () => Promise.reject(new RangeError('late'))],
    ['a non-Error value thrown', () => { throw 'plain string' as unknown; }],
    ['undefined thrown', () => { throw undefined as unknown; }],
  ])('%s → recorded as failed, the ORIGINAL value is rethrown (platform still answers 500)', async (_name, body) => {
    reset();
    const m = monitorFor(stub);
    const serve = m.edge({ provider: 'stripe' }, body);
    const NONE = Symbol('nothing thrown');
    let caught: unknown = NONE;
    try {
      await serve(req());
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBe(NONE); // it threw (undefined included)
    expect(ofKind(stub.records, 'finish')[0]).toMatchObject({ outcome: 'failed' });
    if (_name === 'an Error thrown') expect(caught).toBeInstanceOf(TypeError);
    if (_name === 'a non-Error value thrown') expect(caught).toBe('plain string');
    if (_name === 'undefined thrown') expect(caught).toBeUndefined();
  });

  it('killed mid-run: a handler that never finishes announces itself (start sent early), no finish → the server sweeper marks it incomplete', async () => {
    reset();
    const m = monitorFor(stub, { timeouts: { earlyStartMs: 20, flushMs: 200, requestMs: 1000 } });
    void m.edge({ provider: 'stripe' }, () => new Promise<Response>(() => undefined))(req()); // never settles
    await new Promise((r) => setTimeout(r, 400));
    expect(kinds(stub.records)).toEqual(['start']);
    expect(ofKind(stub.records, 'start')[0]).toMatchObject({ provider: 'stripe' });
  });

  it('a monitor that is off (no key) still runs the handler and returns its Response; invalid provider is not monitored', async () => {
    const off = createMonitor({ onWarn: () => undefined });
    const response = new Response('ok');
    expect(await off.edge({ provider: 'stripe' }, () => response)(req())).toBe(response);
    reset();
    const m = monitorFor(stub);
    const bad = await m.edge({ provider: 'nope' as 'stripe' }, () => response)(req());
    expect(bad).toBe(response);
    expect(stub.records).toEqual([]);
    expect(warningsOf(m).join()).toMatch(/invalid provider/);
  });

  it('ingest down: the handler is not slowed past the budget and its Response still comes back', async () => {
    reset();
    stub.mode = { kind: 'destroy' };
    const m = monitorFor(stub, { timeouts: { flushMs: 100, requestMs: 200 }, limits: { maxAttempts: 1 } });
    const response = new Response('ok');
    const t0 = Date.now();
    expect(await m.edge({ provider: 'stripe' }, () => response)(req())).toBe(response);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('requireEnv()', () => {
  const CANARY = 'canary-value-not-a-secret-123';
  const env = (vars: Record<string, string | undefined>) => (name: string): string | undefined => vars[name];

  it('reports missing NAMES only (unset and empty); set values never leave the process', async () => {
    reset();
    const m = monitorFor(stub);
    const missing = await m.requireEnv(['STRIPE_SECRET_KEY', 'WEBHOOK_SECRET', 'EMPTY_ONE', 'SUPABASE_URL'], env({ STRIPE_SECRET_KEY: CANARY, EMPTY_ONE: '', SUPABASE_URL: CANARY }));
    expect(missing).toEqual(['WEBHOOK_SECRET', 'EMPTY_ONE']);
    expect(stub.invalid).toEqual([]);
    expect(stub.stripped).toBe(0);
    const [rec] = ofKind(stub.records, 'config');
    expect(rec).toMatchObject({ checked: ['STRIPE_SECRET_KEY', 'WEBHOOK_SECRET', 'EMPTY_ONE', 'SUPABASE_URL'], missing: ['WEBHOOK_SECRET', 'EMPTY_ONE'] });
    expect(rec?.sdk_instance).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(stub.records)).not.toContain(CANARY);
  });

  it('everything set → reports checked names with nothing missing (that is what resolves an old incident)', async () => {
    reset();
    const m = monitorFor(stub);
    expect(await m.requireEnv(['A_KEY'], env({ A_KEY: 'x' }))).toEqual([]);
    expect(ofKind(stub.records, 'config')[0]).toMatchObject({ checked: ['A_KEY'], missing: [] });
  });

  it('uses the getEnv option when no getter is passed; with neither it checks nothing and says so', async () => {
    reset();
    const m = monitorFor(stub, { getEnv: (n) => (n === 'A_KEY' ? 'x' : undefined) });
    expect(await m.requireEnv(['A_KEY', 'B_KEY'])).toEqual(['B_KEY']);
    reset();
    const none = monitorFor(stub);
    expect(await none.requireEnv(['A_KEY'])).toEqual([]);
    expect(stub.records).toEqual([]);
    expect(warningsOf(none).join()).toMatch(/no getter/);
  });

  it('a getter that throws (no permission) leaves that name unjudged; invalid and duplicate names are dropped; 50 names at most', async () => {
    reset();
    const m = monitorFor(stub);
    const getter = (n: string): string | undefined => {
      if (n === 'DENIED') throw new Error('NotCapable');
      return undefined;
    };
    const missing = await m.requireEnv(['DENIED', 'ONE', 'ONE', 'bad name', '1STARTS_WITH_DIGIT', '', 'x'.repeat(101), 'OK_TWO'], getter);
    expect(missing).toEqual(['ONE', 'OK_TWO']);
    expect(ofKind(stub.records, 'config')[0]).toMatchObject({ checked: ['ONE', 'OK_TWO'], missing: ['ONE', 'OK_TWO'] });
    reset();
    const many = Array.from({ length: 80 }, (_, i) => `VAR_${i}`);
    const out = await m.requireEnv(many, () => undefined);
    expect(out).toHaveLength(50);
    expect(ofKind(stub.records, 'config')[0]?.checked).toHaveLength(50);
    expect(stub.invalid).toEqual([]);
  });

  it('nothing valid to check → nothing is sent', async () => {
    reset();
    const m = monitorFor(stub);
    expect(await m.requireEnv([], () => 'x')).toEqual([]);
    expect(await m.requireEnv(['bad name'], () => 'x')).toEqual([]);
    expect(await m.requireEnv(undefined as unknown as string[], () => 'x')).toEqual([]);
    expect(stub.records).toEqual([]);
  });

  it('fail-open: ingest down or garbage → still returns the missing names, never throws, within the budget', async () => {
    for (const mode of [{ kind: 'destroy' }, { kind: 'malformed' }, { kind: 'status', status: 500 }] as const) {
      reset();
      stub.mode = mode;
      const m = monitorFor(stub, { timeouts: { flushMs: 100, requestMs: 200 }, limits: { maxAttempts: 1 } });
      const t0 = Date.now();
      expect(await m.requireEnv(['A_KEY'], () => undefined)).toEqual(['A_KEY']);
      expect(Date.now() - t0).toBeLessThan(1500);
    }
  });

  it('a monitor that is off (no key) still answers locally and sends nothing', async () => {
    reset();
    const off = createMonitor({ onWarn: () => undefined });
    expect(await off.requireEnv(['A_KEY', 'B_KEY'], env({ A_KEY: 'x' }))).toEqual(['B_KEY']);
    expect(stub.records).toEqual([]);
  });

  it('after close() nothing more is sent, the answer is still given', async () => {
    reset();
    const m = monitorFor(stub);
    await m.close();
    expect(await m.requireEnv(['A_KEY'], () => undefined)).toEqual(['A_KEY']);
    expect(stub.records).toEqual([]);
  });

  it('the name pattern is the server\'s (a copy that drifts would send names the server refuses)', () => {
    expect(ENV_NAME_RE.source).toBe(CONFIG_NAME_RE.source);
  });
});
