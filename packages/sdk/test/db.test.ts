import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor } from '../src';
import { judgeDbResult } from '../src/util';
import { KEY, monitorFor, ofKind, startStub, warningsOf, type Stub } from './helpers';

// P2.3 ctx.db: duck-typed Supabase result {data, error, count, status}. No supabase-js import. Only the error CODE leaves the host.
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

const CANARY = 'canary.customer@example.com';
// Shapes as postgrest-js builds them: PostgrestError {message, details, hint, code}; a network failure has status 0, code '' or a fetch code.
const pgError = (code: string): Record<string, unknown> => ({
  data: null, count: null, status: 403, statusText: 'Forbidden',
  error: { message: `new row violates row-level security policy (${CANARY})`, details: `Key (email)=(${CANARY}) already exists.`, hint: 'CANARY-HINT', code },
});

describe('judgeDbResult', () => {
  const cases: [string, unknown, number | undefined, unknown][] = [
    ['RLS / privilege 42501', pgError('42501'), undefined, { ok: false, code: 'db_error:42501' }],
    ['unique 23505', pgError('23505'), undefined, { ok: false, code: 'db_error:23505' }],
    ['foreign key 23503', pgError('23503'), 1, { ok: false, code: 'db_error:23503' }],
    ['PostgREST no row for single (code lower-cased)', pgError('PGRST116'), undefined, { ok: false, code: 'db_error:pgrst116' }],
    ['network failure: status 0, empty code', { data: null, count: null, status: 0, error: { message: 'FetchError: x', details: '', hint: '', code: '' } }, undefined, { ok: false, code: 'db_error' }],
    ['network failure: fetch code', { data: null, error: { message: 'x', code: 'ECONNREFUSED' } }, undefined, { ok: false, code: 'db_error:econnrefused' }],
    ['error is a plain string', { data: null, error: 'boom' }, undefined, { ok: false, code: 'db_error' }],
    ['error without a usable code (number, object, long)', { error: { code: 42 } }, undefined, { ok: false, code: 'db_error' }],
    ['hostile code is reduced to a safe slug', { error: { code: 'A b/../\n<x>'.repeat(20) } }, undefined, { ok: false, code: expect.stringMatching(/^db_error:[a-z0-9_.:-]{1,40}$/) as string }],
    ['ok, rows from an array', { data: [{}, {}], error: null, count: null, status: 200 }, 1, { ok: true, rows: 2 }],
    ['ok, one object (single / maybeSingle hit)', { data: { id: 1 }, error: null }, 1, { ok: true, rows: 1 }],
    ['empty array, nothing expected → ok, 0 rows', { data: [], error: null }, undefined, { ok: true, rows: 0 }],
    ['empty array, 1 expected → zero rows', { data: [], error: null, status: 200 }, 1, { ok: false, rows: 0, code: 'db_zero_rows' }],
    ['fewer than expected', { data: [{}], error: null }, 3, { ok: false, rows: 1, code: 'db_zero_rows' }],
    ['exactly as many as expected', { data: [{}, {}], error: null }, 2, { ok: true, rows: 2 }],
    ['null data, count 0, 1 expected → zero rows (count: exact)', { data: null, error: null, count: 0, status: 200 }, 1, { ok: false, rows: 0, code: 'db_zero_rows' }],
    ['null data, count 2 → rows from count', { data: null, error: null, count: 2 }, 1, { ok: true, rows: 2 }],
    ['null data, count undefined → rows unknown, never a failure', { data: null, error: null, status: 204 }, 1, { ok: true }],
    ['null data, count null (a write without select) → unknown', { data: null, error: null, count: null, status: 204 }, 1, { ok: true }],
    ['count that is not a count is ignored', { data: null, error: null, count: -1 }, 1, { ok: true }],
    ['count of NaN is ignored', { data: null, error: null, count: Number.NaN }, 1, { ok: true }],
    ['scalar data (rpc) counts as one row', { data: 42, error: null }, 1, { ok: true, rows: 1 }],
    ['error wins over rows', { data: [{}], error: { code: '42501' } }, 1, { ok: false, code: 'db_error:42501' }],
    ['undefined error field = no error', { data: [{}], error: undefined }, 1, { ok: true, rows: 1 }],
  ];
  it.each(cases)('%s', (_name, result, expectRows, expected) => {
    expect(judgeDbResult(result, expectRows)).toEqual(expected);
  });

  it.each([[null], [undefined], ['text'], [7], [{}], [{ status: 200 }], [[]]])('not a result shape (%j) → undefined', (v) => {
    expect(judgeDbResult(v, 1)).toBeUndefined();
  });

  it('error text is never read: a getter on message/details/hint is not called', () => {
    const touched: string[] = [];
    const error = { code: '42501' };
    for (const k of ['message', 'details', 'hint']) Object.defineProperty(error, k, { get: () => { touched.push(k); return 'x'; } });
    expect(judgeDbResult({ data: null, error }, undefined)).toEqual({ ok: false, code: 'db_error:42501' });
    expect(touched).toEqual([]);
  });
});

describe('ctx.db', () => {
  it('returns the very same result object, records the step, and the handler keeps its own outcome', async () => {
    reset();
    const m = monitorFor(stub);
    const ok = { data: [{ id: 1 }], error: null, count: null, status: 200 };
    const bad = pgError('42501');
    let seen: unknown[] = [];
    const out = await m.webhook({ provider: 'stripe' }, async (ctx) => {
      seen = [ctx.db('upsert_customer', ok), ctx.db('update_subscription', bad, { expectRows: 1 })];
      return 'handler result';
    })();
    expect(out).toBe('handler result');
    expect(seen[0]).toBe(ok);
    expect(seen[1]).toBe(bad);
    const [fin] = ofKind(stub.records, 'finish');
    expect(fin?.outcome).toBe('processed'); // a swallowed error stays the handler's decision; the step says what happened
    expect(fin?.steps).toEqual([
      { name: 'upsert_customer', ok: true, ms: 0, rows: 1 },
      { name: 'update_subscription', ok: false, ms: 0, code: 'db_error:42501' },
    ]);
    expect(stub.invalid).toEqual([]);
    expect(stub.stripped).toBe(0);
  });

  it('zero rows (select) and zero rows (count) are failed steps; no row info is not judged and warns once', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.db('with_select', { data: [], error: null, count: null, status: 200 }, { expectRows: 1 });
      ctx.db('with_count', { data: null, error: null, count: 0, status: 200 }, { expectRows: 1 });
      ctx.db('write_no_select', { data: null, error: null, count: null, status: 204 }, { expectRows: 1 });
      ctx.db('write_no_select_again', { data: null, error: null, count: undefined, status: 204 }, { expectRows: 1 });
    })();
    const steps = ofKind(stub.records, 'finish')[0]?.steps ?? [];
    expect(steps.map((s) => [s.name, s.ok, s.code, s.rows])).toEqual([
      ['with_select', false, 'db_zero_rows', 0],
      ['with_count', false, 'db_zero_rows', 0],
      ['write_no_select', true, undefined, undefined],
      ['write_no_select_again', true, undefined, undefined],
    ]);
    expect(warningsOf(m).filter((w) => /expectRows needs rows/.test(w))).toHaveLength(1); // rate limited
  });

  it('canary: error message, details, hint and row data never leave the host (records and requests)', async () => {
    reset();
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.db('write', pgError('23505'));
      ctx.db('read', { data: [{ email: CANARY }], error: null });
    })();
    const wire = JSON.stringify([stub.records, stub.requests]);
    expect(wire).not.toMatch(/canary|CANARY/i);
    expect(wire).toContain('db_error:23505');
  });

  it('invalid input never throws and never changes the result: not a result shape, bad expectRows, hostile getters', async () => {
    reset();
    const m = monitorFor(stub);
    const hostile = { get data(): never { throw new Error('getter'); }, error: null };
    const results = await m.webhook({ provider: 'stripe' }, async (ctx) => [
      ctx.db('nothing', null),
      ctx.db('text', 'not a result'),
      ctx.db('hostile', hostile),
      ctx.db('bad_expect', { data: [], error: null }, { expectRows: 0 }),
      ctx.db('bad_expect2', { data: [], error: null }, { expectRows: 1.5 }),
      ctx.db('bad_expect3', { data: [], error: null }, { expectRows: Number.NaN }),
      ctx.db('bad_expect4', { data: [], error: null }, { expectRows: '1' as unknown as number }),
    ])();
    expect(results).toHaveLength(7);
    expect(results[0]).toBeNull();
    expect(results[2]).toBe(hostile);
    const steps = ofKind(stub.records, 'finish')[0]?.steps ?? [];
    expect(steps.filter((s) => !s.ok)).toEqual([]); // an invalid option is ignored, never a false alarm
    expect(warningsOf(m).some((w) => /expected a Supabase result/.test(w))).toBe(true);
    expect(warningsOf(m).some((w) => /expectRows must be a whole number/.test(w))).toBe(true);
  });

  it('counts toward the 20-step bound like any step; the handler error still passes through unchanged', async () => {
    reset();
    const m = monitorFor(stub);
    const err = new Error('mine');
    await expect(m.webhook({ provider: 'stripe' }, async (ctx) => {
      for (let i = 0; i < 25; i++) ctx.db(`s${i}`, { data: [], error: null });
      throw err;
    })()).rejects.toBe(err);
    expect(ofKind(stub.records, 'finish')[0]?.steps).toHaveLength(20);
    expect(m.stats().dropped).toBeGreaterThanOrEqual(5);
  });

  it('disabled monitor: pure passthrough, no warning, no network', async () => {
    const warns: string[] = [];
    const m = createMonitor({ apiKey: 'nope', ingestUrl: 'https://x.example.com', onWarn: (w) => warns.push(w) });
    expect(m.enabled).toBe(false);
    const r = pgError('42501');
    expect(await m.webhook({ provider: 'stripe' }, (ctx) => ctx.db('x', r, { expectRows: 1 }))()).toBe(r);
    expect(warns).toHaveLength(1); // only the config warning
    expect(JSON.stringify(warns)).not.toContain(KEY);
  });
});
