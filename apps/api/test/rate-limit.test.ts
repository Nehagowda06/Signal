import { FakeClock } from '@signal/shared/testing';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/rate-limit';

describe('RateLimiter', () => {
  it('boundary: limit allowed, limit+1 blocked, resets after window', () => {
    const c = new FakeClock();
    const l = new RateLimiter(2, 1000, 10, c);
    expect([l.hit('a').allowed, l.hit('a').allowed, l.hit('a').allowed]).toEqual([true, true, false]);
    c.advance(1000);
    expect(l.hit('a').allowed).toBe(true);
  });

  it('bounded: never exceeds maxKeys', () => {
    const l = new RateLimiter(1, 60_000, 5, new FakeClock());
    for (let i = 0; i < 100; i++) l.hit(`k${i}`);
    expect(l.size).toBeLessThanOrEqual(5);
  });
});
