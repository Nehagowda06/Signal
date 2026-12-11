import { describe, expect, it } from 'vitest';
import { advanceMonitor, assertionSchema, assertionsSchema, evaluateAssertions, expectedStatusSchema, parsePath, statusMatches, type Assertion, type CheckClass, type MonitorProgress } from '../src/monitor';

const doc = {
  ok: true, status: 'healthy', count: 5, ratio: 0.5, nothing: null, list: [1, 'two', { id: 3 }], nested: { a: { b: [{ c: 'deep' }] } },
  'hy-phen': 1, __proto__own: 'x', big: 'x'.repeat(500),
};
const run = (a: Assertion) => evaluateAssertions(doc, [a])[0];

describe('parsePath', () => {
  it.each([['a', 1], ['a.b.c', 3], ['a[0]', 2], ['[0]', 1], ['[0].id', 2], ['a[0][1]', 3], ['a.b[2].c', 4], ['hy-phen', 1], ['a_b.c-d', 2]])('valid %s', (p, n) => {
    expect(parsePath(p)).toHaveLength(n);
  });
  it.each(['', '.', 'a.', '.a', 'a..b', 'a[', 'a[]', 'a[-1]', 'a[01]', 'a[x]', 'a[1', 'a]b', '[0]x', 'a[0]b', 'a b', 'a/b', '$.a', '__proto__', 'a.__proto__', 'constructor', 'a.prototype',
    'a.b.c.d.e.f.g.h.i', 'a[1234567]', 'x'.repeat(201), 'a\u0000b', 'a;b', 'a(b)'])('invalid %j', (p) => {
    expect(parsePath(p)).toBeNull();
  });
  it('depth limit: 8 ok, 9 not', () => {
    expect(parsePath('a.b.c.d.e.f.g.h')).toHaveLength(8);
    expect(parsePath('a.b.c.d.e.f.g[0].i')).toBeNull();
    expect(parsePath('a[0][0][0][0][0][0][0]')).toHaveLength(8);
  });
});

describe('evaluateAssertions: table', () => {
  const table: [Assertion, boolean][] = [
    [{ path: 'ok', op: 'eq', value: true }, true], [{ path: 'ok', op: 'eq', value: 'true' }, false], [{ path: 'count', op: 'eq', value: 5 }, true],
    [{ path: 'count', op: 'eq', value: '5' }, false], [{ path: 'nothing', op: 'eq', value: null }, true], [{ path: 'status', op: 'eq', value: 'healthy' }, true],
    [{ path: 'status', op: 'neq', value: 'down' }, true], [{ path: 'status', op: 'neq', value: 'healthy' }, false], [{ path: 'missing', op: 'neq', value: 1 }, false],
    [{ path: 'nothing', op: 'exists' }, true], [{ path: 'missing', op: 'exists' }, false], [{ path: 'missing', op: 'absent' }, true], [{ path: 'ok', op: 'absent' }, false],
    [{ path: 'nested.a.b[0].c', op: 'eq', value: 'deep' }, true], [{ path: 'list[2].id', op: 'eq', value: 3 }, true], [{ path: 'list[9]', op: 'exists' }, false],
    [{ path: 'count', op: 'gt', value: 4 }, true], [{ path: 'count', op: 'gt', value: 5 }, false], [{ path: 'count', op: 'gte', value: 5 }, true],
    [{ path: 'count', op: 'lt', value: 6 }, true], [{ path: 'count', op: 'lt', value: 5 }, false], [{ path: 'count', op: 'lte', value: 5 }, true],
    [{ path: 'ratio', op: 'lt', value: 0.6 }, true], [{ path: 'status', op: 'gt', value: 1 }, false], [{ path: 'missing', op: 'lt', value: 1 }, false],
    [{ path: 'status', op: 'contains', value: 'alth' }, true], [{ path: 'status', op: 'contains', value: 'zzz' }, false], [{ path: 'list', op: 'contains', value: 'two' }, true],
    [{ path: 'list', op: 'contains', value: 'nope' }, false], [{ path: 'count', op: 'contains', value: 5 }, false],
    [{ path: 'list', op: 'type', value: 'array' }, true], [{ path: 'nested', op: 'type', value: 'object' }, true], [{ path: 'nothing', op: 'type', value: 'null' }, true],
    [{ path: 'count', op: 'type', value: 'number' }, true], [{ path: 'count', op: 'type', value: 'string' }, false], [{ path: 'missing', op: 'type', value: 'string' }, false],
    // own properties only: inherited names are simply "missing"
    [{ path: 'toString', op: 'exists' }, false], [{ path: 'status.length', op: 'exists' }, false], [{ path: 'list.length', op: 'exists' }, false],
  ];
  for (const [a, ok] of table) it(`${a.path} ${a.op} ${JSON.stringify(a.value)} → ${ok}`, () => { expect(run(a)?.ok).toBe(ok); });

  it('root array / non-object roots', () => {
    expect(evaluateAssertions([{ id: 1 }], [{ path: '[0].id', op: 'eq', value: 1 }])[0]?.ok).toBe(true);
    expect(evaluateAssertions('str', [{ path: 'a', op: 'exists' }])[0]?.ok).toBe(false);
    expect(evaluateAssertions(null, [{ path: 'a', op: 'absent' }])[0]?.ok).toBe(true);
  });

  it('failure carries a bounded, scrubbed actual (untrusted data); missing = [missing]', () => {
    const r1 = run({ path: 'big', op: 'eq', value: 'y' });
    expect(r1?.actual?.length).toBeLessThanOrEqual(200);
    const key = ['sk', 'live', 'ABCDEFGHIJKLMNOPQRSTUVWX'].join('_');
    const r2 = evaluateAssertions({ v: `token ${key} here\r\nbad` }, [{ path: 'v', op: 'eq', value: 'x' }])[0];
    expect(r2?.actual).not.toContain(key);
    expect(r2?.actual).not.toMatch(/[\r\n]/);
    expect(run({ path: 'nope', op: 'eq', value: 1 })?.actual).toBe('[missing]');
    expect(run({ path: 'nested', op: 'eq', value: 1 })?.actual).toBe('[object]');
    expect(run({ path: 'list', op: 'eq', value: 1 })?.actual).toBe('[array(3)]');
    expect(run({ path: 'ok', op: 'eq', value: 'x' })?.ok).toBe(false);
  });

  it('passing assertions carry no actual; all assertions evaluated (no short circuit)', () => {
    const r = evaluateAssertions(doc, [{ path: 'ok', op: 'eq', value: false }, { path: 'count', op: 'eq', value: 5 }]);
    expect(r.map((x) => x.ok)).toEqual([false, true]);
    expect(r[1]).toEqual({ i: 1, ok: true });
  });

  it('malformed assertion (cannot exist) fails closed', () => {
    expect(evaluateAssertions(doc, [{ path: '__proto__', op: 'exists' }])[0]?.ok).toBe(false);
  });

  it('JSON.parse of a hostile __proto__ key stays an own data property (no pollution, not reachable)', () => {
    const j = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}') as unknown;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(evaluateAssertions(j, [{ path: 'a', op: 'eq', value: 1 }])[0]?.ok).toBe(true);
  });
});

describe('assertion schema', () => {
  const ok = (a: unknown) => assertionSchema.safeParse(a).success;
  it('accepts well-formed', () => {
    for (const a of [{ path: 'a', op: 'exists' }, { path: 'a.b', op: 'eq', value: 1 }, { path: 'a', op: 'type', value: 'array' }, { path: 'a', op: 'gt', value: 1.5 }, { path: 'a', op: 'contains', value: 'x' }]) {
      expect(ok(a), JSON.stringify(a)).toBe(true);
    }
  });
  it('rejects bad ops, bad paths, wrong/missing/extra values, unknown keys, long values', () => {
    for (const a of [{ path: 'a', op: 'regex', value: '.*' }, { path: '$.a', op: 'exists' }, { path: 'a', op: 'eq' }, { path: 'a', op: 'exists', value: 1 }, { path: 'a', op: 'type', value: 'regex' },
      { path: 'a', op: 'gt', value: '1' }, { path: 'a', op: 'contains', value: null }, { path: 'a', op: 'eq', value: { x: 1 } }, { path: 'a', op: 'eq', value: [1] },
      { path: 'a', op: 'eq', value: 'x'.repeat(257) }, { path: 'a', op: 'eq', value: 1, extra: 1 }, { path: 'a', op: 'eq', value: Infinity }, { op: 'exists' }, 'a', null]) {
      expect(ok(a), JSON.stringify(a)).toBe(false);
    }
  });
  it('max 10 assertions', () => {
    const a = { path: 'a', op: 'exists' };
    expect(assertionsSchema.safeParse(Array(10).fill(a)).success).toBe(true);
    expect(assertionsSchema.safeParse(Array(11).fill(a)).success).toBe(false);
  });
});

describe('expected status', () => {
  it('normalizes numbers and ranges; membership', () => {
    const r = expectedStatusSchema.parse([200, [300, 399], [405, 401]]);
    expect(r).toEqual([{ from: 200, to: 200 }, { from: 300, to: 399 }, { from: 401, to: 405 }]);
    expect(statusMatches(200, r)).toBe(true);
    expect(statusMatches(201, r)).toBe(false);
    expect(statusMatches(302, r)).toBe(true);
    expect(statusMatches(403, r)).toBe(true);
    expect(statusMatches(500, r)).toBe(false);
  });
  it('rejects empty, out of range, too many, junk', () => {
    for (const x of [[], [99], [600], ['200'], [[200]], [[200, 300, 400]], Array(11).fill(200), [1.5], 200, null]) expect(expectedStatusSchema.safeParse(x).success, JSON.stringify(x)).toBe(false);
  });
});

describe('advanceMonitor (state machine)', () => {
  const th = { fail: 2, recover: 2 };
  const start = { state: 'unknown' as const, failStreak: 0, passStreak: 0 };
  type Step = MonitorProgress & { transition: 'up' | 'down' | null };
  const run = (classes: CheckClass[]): Step[] => {
    const out: Step[] = [];
    let cur: MonitorProgress = start;
    for (const c of classes) {
      const n = advanceMonitor(cur, c, th);
      out.push(n);
      cur = n;
    }
    return out;
  };
  it('unknown → down after 2 consecutive fails (one fail is not an outage)', () => {
    const r = run(['fail', 'fail']);
    expect(r.map((x) => x.transition)).toEqual([null, 'down']);
    expect(r[1]).toMatchObject({ state: 'down', failStreak: 2, passStreak: 0 });
  });
  it('a pass between fails resets the streak', () => {
    expect(run(['fail', 'pass', 'fail']).map((x) => x.state)).toEqual(['unknown', 'unknown', 'unknown']);
  });
  it('down → up after 2 consecutive passes; further passes/fails do not re-transition', () => {
    const r = run(['fail', 'fail', 'pass', 'pass', 'pass', 'fail']);
    expect(r.map((x) => x.transition)).toEqual([null, 'down', null, 'up', null, null]);
    expect(r.at(-1)?.state).toBe('up');
  });
  it('already down: more fails never transition again', () => {
    const r = run(['fail', 'fail', 'fail', 'fail']);
    expect(r.map((x) => x.transition)).toEqual([null, 'down', null, null]);
  });
  it('blocked_target / internal_error never move streaks or state (not judged, not our claim)', () => {
    const r = run(['fail', 'internal_error', 'blocked_target', 'fail']);
    expect(r.map((x) => x.transition)).toEqual([null, null, null, 'down']); // streak survived the neutral results
    const r2 = run(['internal_error', 'internal_error', 'blocked_target']);
    expect(r2.every((x) => x.state === 'unknown' && x.failStreak === 0)).toBe(true);
  });
  it('threshold 1 = alert on first fail; recover 1 = up on first pass', () => {
    expect(advanceMonitor(start, 'fail', { fail: 1, recover: 1 }).transition).toBe('down');
    expect(advanceMonitor({ state: 'down', failStreak: 3, passStreak: 0 }, 'pass', { fail: 1, recover: 1 }).transition).toBe('up');
  });
  it('streaks are capped (no overflow)', () => {
    let cur: MonitorProgress = { state: 'down', failStreak: 1000, passStreak: 0 };
    cur = advanceMonitor(cur, 'fail', th);
    expect(cur.failStreak).toBe(1000);
  });
});
