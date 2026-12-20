import { describe, expect, it } from 'vitest';
import { compare, groupRoutes, p95Text } from '../src/lib/routeCompare';

const row = (deployEnv, requests, errors, route = '/api/pay') => ({ deployEnv, method: 'POST', route, requests, errors, refused: 0, unfinished: 0, p95: null, release: null });

describe('preview against production', () => {
  it('flags a clear difference with the sample sizes, whichever side is worse', () => {
    expect(compare([row('production', 40, 10), row('preview', 30, 0)])).toBe('Production fails more often than preview: 25% of 40 requests against 0% of 30.');
    expect(compare([row('production', 40, 0), row('preview', 20, 5)])).toBe('Preview fails more often than production: 25% of 20 requests against 0% of 40.');
  });
  it('says nothing with too few requests, a small gap, or one side only', () => {
    expect(compare([row('production', 19, 19), row('preview', 100, 0)])).toBe('');
    expect(compare([row('production', 100, 9), row('preview', 100, 0)])).toBe('');
    expect(compare([row('production', 100, 100)])).toBe('');
  });
  it('groups by method and route, and words the time bound', () => {
    expect(groupRoutes([row('preview', 1, 0), row('production', 1, 0), row('production', 1, 0, '/b')]).map(g => [g.key, g.rows.length])).toEqual([['POST /api/pay', 2], ['POST /b', 1]]);
    expect([p95Text(null), p95Text({ ms: 500, over: false }), p95Text({ ms: 30000, over: true })]).toEqual(['—', 'under 500 ms', 'over 30000 ms']);
  });
});
