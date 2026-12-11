import { describe, expect, it } from 'vitest';
import { createMonitor } from '../src';
import { KEY, stripeEvent } from './helpers';

const p = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * q)] ?? 0;

describe('hot-path overhead (excludes the bounded flush; spec: p95 ≤ 5 ms)', () => {
  it('verify + 2 steps + fetch + finish added per webhook', async () => {
    const accepted = (): Promise<Response> => Promise.resolve(new Response('{"results":[]}', { status: 202 }));
    const m = createMonitor({ apiKey: KEY, ingestUrl: 'https://ingest.example.com', delivery: 'background', onWarn: () => undefined, internals: { fetch: accepted } });
    const wrapped = m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.verify(() => stripeEvent());
      await ctx.step('a', () => 1);
      await ctx.step('b', () => 2);
      await ctx.fetch('up', 'https://api.example.com/v1/x', undefined);
      return { status: 200 };
    });
    const bare = async (): Promise<unknown> => {
      stripeEvent();
      await Promise.resolve(1);
      await Promise.resolve(2);
      await accepted();
      return { status: 200 };
    };
    const time = async (fn: () => Promise<unknown>, n: number): Promise<number[]> => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) {
        const t = performance.now();
        await fn();
        out.push(performance.now() - t);
      }
      return out;
    };
    await time(wrapped, 300); // warmup (JIT)
    const withSdk = await time(wrapped, 3000);
    const without = await time(bare, 3000);
    const overhead = p(withSdk, 0.95) - p(without, 0.5);
    // Reported for the record (STATUS.md); asserted against the spec budget with CI-noise headroom.
    expect(p(withSdk, 0.95), `p50=${p(withSdk, 0.5).toFixed(3)}ms p95=${p(withSdk, 0.95).toFixed(3)}ms p99=${p(withSdk, 0.99).toFixed(3)}ms overhead≈${overhead.toFixed(3)}ms`).toBeLessThan(5);
    await m.close();
    expect(m.stats().buffered).toBeLessThanOrEqual(500);
  });
});
