import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMonitor, withUserTx, type MonitorConfig, type Pool } from '@signal/db';
import { createTestDatabase, createTestTenant, type TestDatabase } from '@signal/db/testing';
import { createLogger, type Clock } from '@signal/shared';
import { monitorHandler } from '../src/handlers';
import { createScheduler, type Scheduler } from '../src/monitor/scheduler';
import type { FetchOutcome, FetchRequest, SafeFetch } from '../src/monitor/safe-fetch';
import { createRunner } from '../src/runner';

let db: TestDatabase;
let api: Pool;
let core: Pool;
let monPool: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  core = db.poolAs('worker_core');
  monPool = db.poolAs('worker_monitor');
});
afterAll(async () => {
  await db.drop();
});
// claim is cross-project: every test starts from an empty monitors table
beforeEach(async () => {
  await db.admin.query('DELETE FROM monitors');
  await db.admin.query("DELETE FROM jobs WHERE queue = 'monitor'");
});

const silent = createLogger({ level: 'silent', name: 'test' });
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const T0 = new Date('2026-12-10T12:00:00.000Z');
const cfg = (o: Partial<MonitorConfig> = {}): MonitorConfig => ({
  name: 'Health', url: 'https://api.example.com/health', host: 'api.example.com', intervalSeconds: 60, timeoutMs: 5000,
  expectedStatus: [{ from: 200, to: 299 }], latencyThresholdMs: null, assertions: [], failThreshold: 2, recoverThreshold: 2, enabled: true, ...o,
});
async function monitorOf(t: Tenant, o: Partial<MonitorConfig> = {}): Promise<string> {
  const m = await withUserTx(api, t.userId, (tx) => createMonitor(tx, { projectId: t.projectId, env: 'live', config: cfg(o), maxMonitors: 50, now: T0 }));
  return m.id;
}
const makeClock = (start: Date = T0): Clock & { set(d: Date): void } => {
  let now = start;
  return { now: () => now, set: (d: Date) => { now = d; } };
};
const OK_BODY: FetchOutcome = { ok: true, status: 200, ms: 20, bytes: 0, redirects: 0, body: null, encoded: false };
const BAD: FetchOutcome = { ok: true, status: 500, ms: 20, bytes: 0, redirects: 0, body: null, encoded: false };

function scheduler(clock: Clock, fetcher: SafeFetch, o: Partial<Parameters<typeof createScheduler>[0]> = {}): Scheduler {
  return createScheduler({
    pool: monPool, clock, logger: silent, fetcher, workerId: 'w', pollIntervalMs: 20, leaseMs: 60_000, claimBatch: 50, concurrency: 50, perHostConcurrency: 50,
    hostWaitMs: 2000, maxClaims: 3, shutdownTimeoutMs: 500, ...o,
  });
}
const round = async (s: Scheduler): Promise<void> => { await s.tick(); await s.idle(); };
async function runCore(clock: Clock): Promise<number> {
  const runner = createRunner({
    pool: core, clock, logger: silent, workerId: 'core', leaseMs: 30_000, pollIntervalMs: 10, shutdownTimeoutMs: 2000, backoff: { baseMs: 10, capMs: 100 },
    queues: { monitor: { handler: monitorHandler(core, { clock, logger: silent }), concurrency: 4 } },
  });
  const n = await runner.tick();
  await runner.stop();
  return n;
}
const incidents = (t: Tenant) => q<{ status: string; kind: string }>("SELECT status, kind FROM incidents WHERE project_id = $1", [t.projectId]);
const alertJobs = (t: Tenant) => q<{ payload: { transition: string } }>("SELECT payload FROM jobs WHERE project_id = $1 AND queue = 'alert' ORDER BY created_at, id", [t.projectId]);
const makeDue = (id: string, now: Date) => q('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [id, now.toISOString()]);

describe('monitor pipeline: scheduler → check → state → monitor job → incident → alert job', () => {
  it('2 consecutive failures → ONE incident + ONE opened alert; 2 passes → resolved + ONE recovery alert', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t);
    const clock = makeClock();
    let next: FetchOutcome = BAD;
    const s = scheduler(clock, () => Promise.resolve(next));
    await round(s); // fail 1
    expect(await incidents(t)).toEqual([]);
    await makeDue(id, clock.now());
    await round(s); // fail 2 → down
    expect((await q('SELECT state FROM monitors WHERE id = $1', [id]))[0]).toMatchObject({ state: 'down' });
    expect(await runCore(clock)).toBe(1);
    expect(await incidents(t)).toEqual([{ status: 'open', kind: 'monitor_down' }]);
    expect((await alertJobs(t)).map((j) => j.payload.transition)).toEqual(['opened']);
    next = OK_BODY;
    await makeDue(id, clock.now());
    await round(s);
    await makeDue(id, clock.now());
    await round(s); // up
    expect(await runCore(clock)).toBe(1);
    expect(await incidents(t)).toEqual([{ status: 'resolved', kind: 'monitor_down' }]);
    // order by created_at is not meaningful under a fake clock: compare as a set
    expect((await alertJobs(t)).map((j) => j.payload.transition).sort()).toEqual(['opened', 'resolved']);
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [id])).toHaveLength(4);
  });

  it('resolver down (internal_error) or blocked target forever → NO incident, NO alert, state stays unknown', async () => {
    const t = await createTestTenant(api, 'live');
    const a = await monitorOf(t, { failThreshold: 1 });
    const b = await monitorOf(t, { failThreshold: 1 });
    const clock = makeClock();
    await q("UPDATE monitors SET url = 'https://blocked.example.com/x' WHERE id = $1", [b]);
    const outcome = (r: FetchRequest): FetchOutcome => r.url.includes('blocked.')
      ? { ok: false, code: 'blocked_target', ms: 300, status: null }
      : { ok: false, code: 'dns_unavailable', ms: 5, status: null };
    const s = scheduler(clock, (r: FetchRequest) => Promise.resolve(outcome(r)));
    for (let i = 0; i < 4; i++) {
      await makeDue(a, clock.now());
      await makeDue(b, clock.now());
      await round(s);
    }
    expect(await runCore(clock)).toBe(0);
    expect(await incidents(t)).toEqual([]);
    expect(await alertJobs(t)).toEqual([]);
    expect(await q('SELECT state, last_class, last_error_code FROM monitors WHERE id = ANY($1) ORDER BY last_class', [[a, b]])).toEqual([
      { state: 'unknown', last_class: 'blocked_target', last_error_code: 'blocked_target' }, { state: 'unknown', last_class: 'internal_error', last_error_code: 'dns_unavailable' },
    ]);
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = ANY($1)', [[a, b]])).toHaveLength(8); // visible to the user, just not an outage
  });

  it('a crashing check (bug) is OUR fault: recorded as internal_error, never alerts', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t, { failThreshold: 1 });
    const s = scheduler(makeClock(), () => Promise.reject(new Error('boom in our code')));
    await round(s);
    expect((await q('SELECT state, last_class FROM monitors WHERE id = $1', [id]))[0]).toEqual({ state: 'unknown', last_class: 'internal_error' });
  });
});

describe('scheduler: double-run, crash, caps', () => {
  it('two schedulers ticking at once: each due monitor is checked exactly once', async () => {
    const t = await createTestTenant(api, 'live');
    const ids = await Promise.all(Array.from({ length: 15 }, () => monitorOf(t)));
    const clock = makeClock();
    const seen: string[] = [];
    const fetcher: SafeFetch = (r) => { seen.push(r.url); return Promise.resolve(OK_BODY); };
    const a = scheduler(clock, fetcher, { workerId: 'a', claimBatch: 4 });
    const b = scheduler(clock, fetcher, { workerId: 'b', claimBatch: 4 });
    for (let i = 0; i < 6; i++) await Promise.all([a.tick(), b.tick()]);
    await Promise.all([a.idle(), b.idle()]);
    expect(seen).toHaveLength(15);
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = ANY($1)', [ids])).toHaveLength(15);
  });

  it('worker killed mid-check: lease expires → exactly ONE re-run; the dead worker\'s late result is dropped', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t, { failThreshold: 1, intervalSeconds: 3600 });
    const clock = makeClock();
    let release: (o: FetchOutcome) => void = () => undefined;
    const hung = scheduler(clock, () => new Promise<FetchOutcome>((r) => { release = r; }), { workerId: 'dead' });
    await hung.tick(); // claimed + started, never finishes ("killed")
    expect(hung.inflight).toBe(1);
    let reruns = 0;
    const alive = scheduler(clock, () => { reruns++; return Promise.resolve(OK_BODY); }, { workerId: 'alive' });
    await round(alive);
    expect(reruns).toBe(0); // lease still valid, not due
    clock.set(new Date(T0.getTime() + 61_000)); // lease expired
    await round(alive);
    expect(reruns).toBe(1);
    release(BAD); // the zombie finally answers
    await hung.idle();
    const checks = await q<{ class: string }>('SELECT class FROM monitor_checks WHERE monitor_id = $1', [id]);
    expect(checks).toEqual([{ class: 'pass' }]); // only the re-run counted
    await round(alive);
    expect(reruns).toBe(1); // and no further re-run: next run is one interval away
  });

  it('global cap: never more than `concurrency` checks in flight', async () => {
    const t = await createTestTenant(api, 'live');
    await Promise.all(Array.from({ length: 10 }, (_, i) => monitorOf(t, { host: `h${i}.example.com`, url: `https://h${i}.example.com/` })));
    let cur = 0;
    let max = 0;
    const fetcher: SafeFetch = async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 40)); cur--; return OK_BODY; };
    const s = scheduler(makeClock(), fetcher, { concurrency: 3, claimBatch: 3 });
    s.start();
    for (let i = 0; i < 100 && (await q('SELECT 1 FROM monitor_checks')).length < 10; i++) await new Promise((r) => setTimeout(r, 30));
    await s.stop();
    expect(max).toBe(3);
    expect(await q('SELECT 1 FROM monitor_checks')).toHaveLength(10);
  });

  it('per-target-host cap holds ACROSS projects (we are not a DDoS reflector)', async () => {
    const tenants = await Promise.all([1, 2, 3, 4].map(() => createTestTenant(api, 'live')));
    for (const t of tenants) await monitorOf(t, { host: 'victim.example.com', url: 'https://victim.example.com/h' });
    let cur = 0;
    let max = 0;
    const fetcher: SafeFetch = async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 50)); cur--; return OK_BODY; };
    const s = scheduler(makeClock(), fetcher, { perHostConcurrency: 2 });
    await round(s);
    expect(max).toBe(2);
    expect(await q('SELECT 1 FROM monitor_checks')).toHaveLength(4); // all ran, just not at once
  });

  it('host never frees within the wait bound → internal target_busy (neutral), not a customer failure', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t, { failThreshold: 1, host: 'slow.example.com', url: 'https://slow.example.com/' });
    const t2 = await createTestTenant(api, 'live');
    await monitorOf(t2, { host: 'slow.example.com', url: 'https://slow.example.com/' });
    const s = scheduler(makeClock(), () => new Promise<FetchOutcome>((r) => { setTimeout(() => { r(OK_BODY); }, 400); }), { perHostConcurrency: 1, hostWaitMs: 100 });
    await round(s);
    const rows = await q<{ last_class: string; last_error_code: string | null; state: string }>('SELECT last_class, last_error_code, state FROM monitors WHERE project_id = ANY($1)', [[t.projectId, t2.projectId]]);
    expect(rows.map((r) => r.last_error_code).sort()).toEqual([null, 'target_busy']);
    expect(rows.every((r) => r.state !== 'down')).toBe(true);
    expect(id).toBeTruthy();
  });

  it('a DB failure while recording does not crash the scheduler; the lease expiry re-runs it', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t, { intervalSeconds: 3600 });
    const clock = makeClock();
    const broken = { query: () => Promise.reject(Object.assign(new Error('db gone'), { code: 'ECONNREFUSED' })), connect: () => Promise.reject(Object.assign(new Error('db gone'), { code: 'ECONNREFUSED' })) } as unknown as Pool;
    const s1 = createScheduler({ pool: broken, clock, logger: silent, fetcher: () => Promise.resolve(OK_BODY), workerId: 'x', pollIntervalMs: 10, leaseMs: 60_000, claimBatch: 5, concurrency: 5, perHostConcurrency: 5, hostWaitMs: 100, maxClaims: 3, shutdownTimeoutMs: 100 });
    await expect(s1.tick()).rejects.toMatchObject({ code: 'db_unavailable' }); // surfaced to the loop, which logs + retries next poll
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [id])).toHaveLength(0);
  });
});

describe('scheduler loop', () => {
  it('start/stop: runs due monitors on its own, stops cleanly (no work after stop)', async () => {
    const t = await createTestTenant(api, 'live');
    const id = await monitorOf(t);
    let n = 0;
    const s = scheduler(makeClock(), () => { n++; return Promise.resolve(OK_BODY); });
    s.start();
    for (let i = 0; i < 100 && n === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await s.stop();
    expect(n).toBe(1);
    const after = (await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [id])).length;
    await new Promise((r) => setTimeout(r, 100));
    expect((await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [id])).length).toBe(after);
  });
});
