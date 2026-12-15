import { describe, expect, it, vi } from 'vitest';
import { createLogger, parseMonitorWorkerConfig, parseWorkerConfig } from '@signal/shared';
import { maintenanceDue } from '../src/tick';
import { tickHandler, type TickRequest, type TickResponse } from '../src/tick-http';

// The tick address: only the bearer secret opens it, it fails closed, and answers never carry error text. No database needed.

// Built at run time, so no secret-shaped literal sits in the source (the repo secret scan must stay quiet). 41 characters: passes the 32 minimum.
const SECRET = ['tick', 'secret', 'fixture', 'z'.repeat(24)].join('-');
const DB_PASSWORD = ['pass', 'word'].join('');
const silent = createLogger({ level: 'silent', name: 'test' });

function call(h: ReturnType<typeof tickHandler>, o: { method?: string; authorization?: string } = {}): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  const req: TickRequest = { method: o.method ?? 'POST', headers: o.authorization === undefined ? {} : { authorization: o.authorization } };
  const headers: Record<string, string> = {};
  let status = 0;
  return new Promise((done) => {
    const res: TickResponse = {
      set statusCode(n: number) { status = n; },
      get statusCode() { return status; },
      setHeader: (k: string, v: string) => { headers[k] = v; },
      end: (b: string) => { done({ status, body: b, headers }); },
    };
    void h(req, res);
  });
}

describe('tick address', () => {
  it('runs once with the right secret and answers its counts', async () => {
    const run = vi.fn(() => Promise.resolve({ rounds: 1, jobsStarted: 2 }));
    const r = await call(tickHandler({ secret: SECRET, run, logger: silent }), { authorization: `Bearer ${SECRET}` });
    expect([r.status, JSON.parse(r.body), run.mock.calls.length]).toEqual([200, { rounds: 1, jobsStarted: 2 }, 1]);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('every wrong way in gets the same 401 and never runs', async () => {
    const run = vi.fn(() => Promise.resolve({}));
    const h = tickHandler({ secret: SECRET, run, logger: silent });
    const bad = [undefined, '', 'Bearer ', 'Bearer wrong', `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`, SECRET, `Basic ${SECRET}`, `bearer ${SECRET}`];
    for (const authorization of bad) {
      const r = await call(h, authorization === undefined ? {} : { authorization });
      expect([r.status, r.body], String(authorization)).toEqual([401, '{"error":"unauthorized"}']);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('only POST; a GET with the right secret is refused', async () => {
    const run = vi.fn(() => Promise.resolve({}));
    const r = await call(tickHandler({ secret: SECRET, run, logger: silent }), { method: 'GET', authorization: `Bearer ${SECRET}` });
    expect([r.status, r.headers.allow, run.mock.calls.length]).toEqual([405, 'POST', 0]);
  });

  it('no secret configured: closed (503), even for a request that sends a token', async () => {
    const run = vi.fn(() => Promise.resolve({}));
    const h = tickHandler({ secret: null, run, logger: silent });
    for (const authorization of [undefined, 'Bearer ', `Bearer ${SECRET}`]) {
      const r = await call(h, authorization === undefined ? {} : { authorization });
      expect([r.status, r.body]).toEqual([503, '{"error":"not_configured"}']);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('a failing tick answers 500 with a fixed body: no error text, no secret', async () => {
    const run = vi.fn(() => Promise.reject(new Error(`connection to postgres://user:${DB_PASSWORD}@db.example failed; token ${SECRET}`)));
    const r = await call(tickHandler({ secret: SECRET, run, logger: silent }), { authorization: `Bearer ${SECRET}` });
    expect([r.status, r.body]).toEqual([500, '{"error":"tick_failed"}']);
    expect(r.body).not.toContain(DB_PASSWORD);
  });
});

describe('tick settings', () => {
  const worker = { APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://localhost/x' };
  const monitor = { APP_ENV: 'test', MONITOR_DATABASE_URL: 'postgres://localhost/x' };

  it('default: no secret (tick closed), 25 s budget; both set when given', () => {
    expect(parseWorkerConfig(worker)).toMatchObject({ tickSecret: null, tickBudgetMs: 25_000 });
    expect(parseMonitorWorkerConfig(monitor)).toMatchObject({ tickSecret: null, tickBudgetMs: 25_000 });
    const given = { TICK_SECRET: SECRET, TICK_BUDGET_MS: '40000' };
    expect(parseWorkerConfig({ ...worker, ...given })).toMatchObject({ tickSecret: SECRET, tickBudgetMs: 40_000 });
    expect(parseMonitorWorkerConfig({ ...monitor, ...given })).toMatchObject({ tickSecret: SECRET, tickBudgetMs: 40_000 });
  });

  it('a short secret or a silly budget refuses to boot', () => {
    for (const bad of [{ TICK_SECRET: 'short' }, { TICK_BUDGET_MS: '10' }, { TICK_BUDGET_MS: '999999999' }]) {
      expect(() => parseWorkerConfig({ ...worker, ...bad }), JSON.stringify(bad)).toThrow();
      expect(() => parseMonitorWorkerConfig({ ...monitor, ...bad }), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('upkeep without a timer', () => {
  const at = (iso: string): Date => new Date(iso);
  it('due on the minute that falls on the interval, once per interval', () => {
    const interval = 10 * 60_000;
    const due = Array.from({ length: 60 }, (_, i) => maintenanceDue(new Date(at('2026-12-10T12:00:00Z').getTime() + i * 60_000), interval));
    expect(due.filter(Boolean)).toHaveLength(6); // 60 ticks, every 10th
    expect(due[0]).toBe(true);
    expect(due[1]).toBe(false);
  });
  it('an interval shorter than a tick means every tick', () => {
    expect(maintenanceDue(at('2026-12-10T12:03:00Z'), 1000)).toBe(true);
    expect(maintenanceDue(at('2026-12-10T12:04:00Z'), 0)).toBe(true);
  });
});
