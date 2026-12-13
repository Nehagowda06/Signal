import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimDueMonitors, createMonitor, deleteMonitor, getMonitor, listMonitors, processMonitorJob, reapExpiredLeases, recordCheck, updateMonitor, withUserTx,
  type CheckOutcome, type DueMonitor, type MonitorConfig, type Pool,
} from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let api: Pool;
let core: Pool;
let mon: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  core = db.poolAs('worker_core');
  mon = db.poolAs('worker_monitor');
});
afterAll(async () => {
  await db.drop();
});

const T0 = new Date('2026-12-10T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const tenant = (env: 'test' | 'live' = 'live'): Promise<Tenant> => createTestTenant(api, env);

const cfg = (o: Partial<MonitorConfig> = {}): MonitorConfig => ({
  name: 'Health', url: 'https://api.example.com/health', host: 'api.example.com', intervalSeconds: 60, timeoutMs: 5000,
  expectedStatus: [{ from: 200, to: 299 }], latencyThresholdMs: null, assertions: [], failThreshold: 2, recoverThreshold: 2, enabled: true, ...o,
});
const make = (t: Tenant, o: Partial<MonitorConfig> = {}, max = 10) =>
  withUserTx(api, t.userId, (tx) => createMonitor(tx, { projectId: t.projectId, env: 'live', config: cfg(o), maxMonitors: max, now: T0 }));
const PASS: CheckOutcome = { class: 'pass', status: 200, ms: 40, errorCode: null, bytes: 10, assertions: [] };
const FAIL: CheckOutcome = { class: 'fail', status: 500, ms: 40, errorCode: 'status_mismatch', bytes: 10, assertions: [] };
const BLOCKED: CheckOutcome = { class: 'blocked_target', status: null, ms: 300, errorCode: 'blocked_target', bytes: null, assertions: [] };
const INTERNAL: CheckOutcome = { class: 'internal_error', status: null, ms: null, errorCode: 'dns_unavailable', bytes: null, assertions: [] };

/** Claim exactly this tenant's monitor (the table is shared by every test: others may be due too). */
async function claim(id: string, now: Date = T0): Promise<DueMonitor> {
  await q('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [id, now.toISOString()]);
  for (let i = 0; i < 20; i++) {
    const got = await claimDueMonitors(mon, { now, limit: 100, leaseMs: 60_000, workerId: 'w1' });
    const mine = got.find((m) => m.id === id);
    if (mine) return mine;
  }
  throw new Error('monitor not claimed');
}
const row = async (id: string) => (await q<Record<string, unknown>>('SELECT * FROM monitors WHERE id = $1', [id]))[0] ?? {};
const jobs = (t: Tenant) => q<{ payload: { monitor_id: string; check_id: string } }>("SELECT payload FROM jobs WHERE project_id = $1 AND queue = 'monitor' ORDER BY created_at, id", [t.projectId]);
const incidents = (t: Tenant) => q<{ status: string; occurrence_count: number; kind: string; subject_key: string; resolved_by: string | null }>(
  "SELECT status, occurrence_count, kind, subject_key, resolved_by FROM incidents WHERE project_id = $1 AND kind = 'monitor_down' ORDER BY created_at, id", [t.projectId]);
const alertJobs = (t: Tenant) => q<{ payload: { transition: string } }>("SELECT payload FROM jobs WHERE project_id = $1 AND queue = 'alert' ORDER BY created_at, id", [t.projectId]);

describe('monitors CRUD (dashboard ctx)', () => {
  it('create → scheduled now, state unknown, audited; list/get shaped; env scoped', async () => {
    const t = await tenant();
    const m = await make(t, { name: 'A' });
    expect(m).toMatchObject({ name: 'A', env: 'live', state: 'unknown', enabled: true, intervalSeconds: 60, lastCheckedAt: null });
    expect(m.nextRunAt.getTime()).toBe(T0.getTime());
    expect(await withUserTx(api, t.userId, (tx) => listMonitors(tx, t.projectId, 'live'))).toHaveLength(1);
    expect(await withUserTx(api, t.userId, (tx) => listMonitors(tx, t.projectId, 'test'))).toHaveLength(0);
    expect(await q("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'monitor.create' AND target_id = $2", [t.projectId, m.id])).toHaveLength(1);
  });

  it('quota per project holds under concurrency', async () => {
    const t = await tenant();
    const res = await Promise.allSettled(Array.from({ length: 8 }, () => make(t, {}, 3)));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of res) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'limit_reached' });
  });

  it('tenant isolation: another user sees/changes/deletes nothing (404), and raw SQL as api is RLS-filtered', async () => {
    const a = await tenant();
    const b = await tenant();
    const m = await make(a);
    const asB = <T>(fn: Parameters<typeof withUserTx<T>>[2]) => withUserTx(api, b.userId, fn);
    await expect(asB((tx) => getMonitor(tx, a.projectId, m.id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(asB((tx) => getMonitor(tx, b.projectId, m.id))).rejects.toMatchObject({ code: 'not_found' }); // own project id + foreign monitor id
    await expect(asB((tx) => updateMonitor(tx, { projectId: b.projectId, id: m.id, patch: { name: 'x' }, now: T0 }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(asB((tx) => deleteMonitor(tx, { projectId: b.projectId, id: m.id, now: T0 }))).rejects.toMatchObject({ code: 'not_found' });
    expect(await asB((tx) => listMonitors(tx, a.projectId, 'live'))).toEqual([]);
    const raw = await withUserTx(api, b.userId, async (tx) => (await (await import('../src/tx')).clientOf(tx).query('SELECT id FROM monitors')).rowCount);
    expect(raw).toBe(0);
    expect(await row(m.id)).toMatchObject({ name: 'Health' });
  });

  it('judging edits reset state + bump config_version + reschedule; name-only edit touches nothing else', async () => {
    const t = await tenant();
    const m = await make(t);
    const d = await claim(m.id);
    await recordCheck(mon, d, FAIL, at(1000));
    await recordCheck(mon, await claim(m.id, at(61_000)), FAIL, at(62_000));
    expect((await row(m.id)).state).toBe('down');
    const v0 = (await row(m.id)).config_version as number;
    await withUserTx(api, t.userId, (tx) => updateMonitor(tx, { projectId: t.projectId, id: m.id, patch: { name: 'Renamed' }, now: at(70_000) }));
    expect(await row(m.id)).toMatchObject({ name: 'Renamed', state: 'down', config_version: v0 });
    await withUserTx(api, t.userId, (tx) => updateMonitor(tx, { projectId: t.projectId, id: m.id, patch: { url: 'https://api.example.com/v2', host: 'api.example.com' }, now: at(80_000) }));
    const r = await row(m.id);
    expect(r).toMatchObject({ state: 'unknown', fail_streak: 0, pass_streak: 0, config_version: v0 + 1, lease_id: null });
    expect((r.next_run_at as Date).getTime()).toBe(at(80_000).getTime());
    expect(await q("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'monitor.update'", [t.projectId])).toHaveLength(2);
  });

  it('saving the whole form with unchanged judging values keeps the state (the database reorders JSON keys)', async () => {
    const t = await tenant();
    const assertions = [{ path: 'status', op: 'eq' as const, value: 'ok' }];
    const m = await make(t, { failThreshold: 1, assertions });
    await recordCheck(mon, await claim(m.id), FAIL, at(1000));
    const v0 = (await row(m.id)).config_version as number;
    const same = { name: 'Renamed', url: cfg().url, host: cfg().host, intervalSeconds: 60, expectedStatus: cfg().expectedStatus, latencyThresholdMs: null, assertions };
    await withUserTx(api, t.userId, (tx) => updateMonitor(tx, { projectId: t.projectId, id: m.id, patch: same, now: at(70_000) }));
    expect(await row(m.id)).toMatchObject({ name: 'Renamed', state: 'down', config_version: v0 });
  });

  it('delete cascades checks and silently resolves its live incident (no recovery mail)', async () => {
    const t = await tenant();
    const m = await make(t, { failThreshold: 1 });
    await recordCheck(mon, await claim(m.id), FAIL, at(1000));
    await processMonitorJob(core, { projectId: t.projectId, monitorId: m.id, now: at(2000) });
    expect((await incidents(t))[0]).toMatchObject({ status: 'open' });
    const before = (await alertJobs(t)).length;
    await withUserTx(api, t.userId, (tx) => deleteMonitor(tx, { projectId: t.projectId, id: m.id, now: at(3000) }));
    expect((await incidents(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'user' });
    expect((await alertJobs(t)).length).toBe(before); // nothing "recovered": no mail
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(0);
    expect(await q("SELECT 1 FROM audit_log WHERE action = 'monitor.delete' AND target_id = $1", [m.id])).toHaveLength(1);
  });
});

describe('claim (scheduler side)', () => {
  it('claims due monitors only: not future, not disabled, not already leased; leaves a lease and a jittered next run', async () => {
    const t = await tenant();
    const due = await make(t, { intervalSeconds: 600 });
    const future = await make(t);
    const off = await make(t, { enabled: false });
    await q('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [future.id, at(3_600_000).toISOString()]);
    await q('UPDATE monitors SET next_run_at = $2 WHERE id = ANY($1)', [[due.id, off.id], T0.toISOString()]);
    const got = await claimDueMonitors(mon, { now: T0, limit: 500, leaseMs: 60_000, workerId: 'w1' });
    const ids = got.map((m) => m.id);
    expect(ids).toContain(due.id);
    expect(ids).not.toContain(future.id);
    expect(ids).not.toContain(off.id);
    const r = await row(due.id);
    expect(r.lease_id).not.toBeNull();
    expect(r.claim_count).toBe(1);
    const gap = (r.next_run_at as Date).getTime() - T0.getTime();
    expect(gap).toBeGreaterThanOrEqual(540_000); // 600 s ± 10 %
    expect(gap).toBeLessThanOrEqual(660_000);
    // leased → not claimable again even if (artificially) due
    await q('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [due.id, T0.toISOString()]);
    expect((await claimDueMonitors(mon, { now: T0, limit: 500, leaseMs: 60_000, workerId: 'w2' })).map((m) => m.id)).not.toContain(due.id);
  });

  it('no catch-up burst: a monitor overdue by hours runs ONCE, next run is one interval ahead', async () => {
    const t = await tenant();
    const m = await make(t, { intervalSeconds: 60 });
    await q('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [m.id, at(-6 * 3_600_000).toISOString()]);
    const first = await claimDueMonitors(mon, { now: T0, limit: 500, leaseMs: 60_000, workerId: 'w' });
    expect(first.filter((x) => x.id === m.id)).toHaveLength(1);
    expect((await row(m.id)).next_run_at as Date).toBeInstanceOf(Date);
    expect(((await row(m.id)).next_run_at as Date).getTime()).toBeGreaterThan(T0.getTime());
  });

  it('two schedulers racing: every monitor is claimed by exactly one (SKIP LOCKED)', async () => {
    const t = await tenant();
    const ms = await Promise.all(Array.from({ length: 12 }, () => make(t, {}, 50)));
    await q('UPDATE monitors SET next_run_at = $2 WHERE project_id = $1', [t.projectId, T0.toISOString()]);
    const mon2 = db.poolAs('worker_monitor');
    const results = await Promise.all([1, 2, 3, 4].map((i) => claimDueMonitors(i % 2 ? mon : mon2, { now: T0, limit: 500, leaseMs: 60_000, workerId: `w${i}` })));
    const mine = results.flat().filter((x) => x.projectId === t.projectId).map((x) => x.id);
    expect(new Set(mine).size).toBe(mine.length); // no duplicates
    expect(mine.sort()).toEqual(ms.map((m) => m.id).sort()); // none lost
  });
});

describe('lease reaper (crash recovery)', () => {
  it('worker killed mid-check: expired lease → due once more → ONE re-run; the late result of the dead worker is dropped', async () => {
    const t = await tenant();
    const m = await make(t, { intervalSeconds: 3600 });
    const dead = await claim(m.id); // claim_count 1, lease until T0+60s, never recorded
    expect((await reapExpiredLeases(mon, { now: at(30_000), maxClaims: 3 }))).toMatchObject({ rerun: 0 }); // lease still valid
    const reaped = await reapExpiredLeases(mon, { now: at(61_000), maxClaims: 3 });
    expect(reaped.rerun).toBeGreaterThanOrEqual(1);
    expect(await row(m.id)).toMatchObject({ lease_id: null, leased_by: null });
    const again = await claimDueMonitors(mon, { now: at(61_000), limit: 500, leaseMs: 60_000, workerId: 'w2' });
    expect(again.filter((x) => x.id === m.id)).toHaveLength(1);
    const reRun = again.find((x) => x.id === m.id);
    expect(reRun?.leaseId).not.toBe(dead.leaseId);
    // the "dead" worker wakes up late and tries to record: fenced out
    expect(await recordCheck(mon, dead, PASS, at(62_000))).toBe('stale');
    expect(await recordCheck(mon, reRun as DueMonitor, PASS, at(63_000))).toBe('recorded');
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(1);
  });

  it('poison monitor (keeps killing the runner): after maxClaims it is NOT re-run immediately, keeps its schedule', async () => {
    const t = await tenant();
    const m = await make(t, { intervalSeconds: 3600 });
    await q('UPDATE monitors SET claim_count = 3, lease_id = gen_random_uuid(), leased_until = $2, next_run_at = $3 WHERE id = $1', [m.id, at(-1000).toISOString(), at(3_000_000).toISOString()]);
    const r = await reapExpiredLeases(mon, { now: T0, maxClaims: 3 });
    expect(r.abandoned).toBeGreaterThanOrEqual(1);
    expect(await row(m.id)).toMatchObject({ lease_id: null, claim_count: 0 });
    expect(((await row(m.id)).next_run_at as Date).getTime()).toBe(at(3_000_000).getTime());
  });
});

describe('recordCheck: state machine + atomicity + fencing', () => {
  it('2 fails → down (+ ONE monitor job, same tx); 2 passes → up (+ job); neutral results move nothing', async () => {
    const t = await tenant();
    const m = await make(t);
    expect(await recordCheck(mon, await claim(m.id), FAIL, at(1000))).toBe('recorded');
    expect(await jobs(t)).toHaveLength(0);
    await recordCheck(mon, await claim(m.id, at(61_000)), INTERNAL, at(62_000));
    await recordCheck(mon, await claim(m.id, at(121_000)), BLOCKED, at(122_000));
    expect(await row(m.id)).toMatchObject({ state: 'unknown', fail_streak: 1, last_class: 'blocked_target', last_error_code: 'blocked_target' });
    await recordCheck(mon, await claim(m.id, at(181_000)), FAIL, at(182_000));
    expect(await row(m.id)).toMatchObject({ state: 'down', fail_streak: 2, state_seq: 1 });
    expect(await jobs(t)).toHaveLength(1);
    await recordCheck(mon, await claim(m.id, at(241_000)), PASS, at(242_000));
    expect((await row(m.id)).state).toBe('down');
    await recordCheck(mon, await claim(m.id, at(301_000)), PASS, at(302_000));
    expect(await row(m.id)).toMatchObject({ state: 'up', state_seq: 2, claim_count: 0, lease_id: null });
    expect(await jobs(t)).toHaveLength(2);
    const checks = await q<{ class: string; transition: string | null }>('SELECT class, transition FROM monitor_checks WHERE monitor_id = $1 ORDER BY checked_at', [m.id]);
    expect(checks.map((c) => c.transition)).toEqual([null, null, null, 'down', null, 'up']);
  });

  it('a check row stores class/status/ms/error/bytes + small assertion results, never a body', async () => {
    const t = await tenant();
    const m = await make(t);
    await recordCheck(mon, await claim(m.id), { class: 'fail', status: 200, ms: 12, errorCode: 'assertion_failed', bytes: 77, assertions: [{ i: 0, ok: false, actual: 'nope' }] }, at(1000));
    expect((await q('SELECT class, status, ms, error_code, bytes, assertions FROM monitor_checks WHERE monitor_id = $1', [m.id]))[0])
      .toEqual({ class: 'fail', status: 200, ms: 12, error_code: 'assertion_failed', bytes: 77, assertions: [{ i: 0, ok: false, actual: 'nope' }] });
  });

  it('fence: wrong lease, config edited meanwhile, disabled meanwhile → dropped, nothing written', async () => {
    const t = await tenant();
    const m = await make(t);
    const d = await claim(m.id);
    expect(await recordCheck(mon, { ...d, leaseId: randomUUID() }, FAIL, at(1000))).toBe('stale');
    await withUserTx(api, t.userId, (tx) => updateMonitor(tx, { projectId: t.projectId, id: m.id, patch: { assertions: [{ path: 'a', op: 'exists' }] }, now: at(500) }));
    expect(await recordCheck(mon, d, FAIL, at(1000))).toBe('stale'); // old config_version (and the edit dropped the lease)
    const d2 = await claim(m.id, at(2000));
    await withUserTx(api, t.userId, (tx) => updateMonitor(tx, { projectId: t.projectId, id: m.id, patch: { enabled: false }, now: at(2500) }));
    expect(await recordCheck(mon, d2, FAIL, at(3000))).toBe('stale');
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(0);
    expect(await jobs(t)).toHaveLength(0);
  });

  it('the same lease recorded concurrently: exactly one wins (row lock + lease cleared)', async () => {
    const t = await tenant();
    const m = await make(t, { failThreshold: 1 });
    const d = await claim(m.id);
    const res = await Promise.all(Array.from({ length: 6 }, () => recordCheck(mon, d, FAIL, at(1000))));
    expect(res.filter((r) => r === 'recorded')).toHaveLength(1);
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(1);
    expect(await jobs(t)).toHaveLength(1);
  });

  it('recording is bound to the monitor\'s own project ctx: a forged project id cannot touch another tenant\'s monitor', async () => {
    const a = await tenant();
    const b = await tenant();
    const m = await make(a);
    const d = await claim(m.id);
    expect(await recordCheck(mon, { ...d, projectId: b.projectId, environmentId: b.environmentId }, FAIL, at(1000))).toBe('stale');
    expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(0);
  });
});

describe('worker_monitor privileges (least privilege)', () => {
  it('no access to incidents, alerts, recipients, events, outbox; cannot read jobs; cannot write other queues or other projects', async () => {
    const t = await tenant();
    const o = await tenant();
    for (const table of ['incidents', 'incident_links', 'alert_recipients', 'email_outbox', 'events', 'deliveries', 'api_keys', 'projects', 'users', 'jobs']) {
      await expect(mon.query(`SELECT 1 FROM ${table} LIMIT 1`), table).rejects.toMatchObject({ code: '42501' });
    }
    const c = await mon.connect();
    try {
      const ins = (project: string, queue: string): Promise<unknown> => c.query('SAVEPOINT s').then(() => c.query(
        "INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at) VALUES ($1, $2, '{}', $3, now(), now())", [project, queue, randomUUID()])
        .catch(async (e: unknown) => { await c.query('ROLLBACK TO SAVEPOINT s'); throw e; }));
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.project_id', $1, true)", [t.projectId]);
      await ins(t.projectId, 'monitor'); // allowed: own ctx project, queue monitor
      await expect(ins(t.projectId, 'alert')).rejects.toMatchObject({ code: '42501' }); // other queue
      await expect(ins(o.projectId, 'monitor')).rejects.toMatchObject({ code: '42501' }); // other project
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    await expect(mon.query("DELETE FROM monitors WHERE id = '00000000-0000-0000-0000-000000000000'")).rejects.toMatchObject({ code: '42501' });
    await expect(mon.query("UPDATE monitors SET url = 'http://evil' WHERE false")).rejects.toMatchObject({ code: '42501' }); // config columns are not writable
  });
});

describe('monitor state → incident (worker_core, project ctx)', () => {
  const down = async (t: Tenant, o: Partial<MonitorConfig> = {}) => {
    const m = await make(t, { failThreshold: 1, recoverThreshold: 1, ...o });
    await recordCheck(mon, await claim(m.id), FAIL, at(1000));
    return m;
  };
  const sync = (t: Tenant, id: string, now: Date) => processMonitorJob(core, { projectId: t.projectId, monitorId: id, now });

  it('down → ONE incident (kind monitor_down, evidence, subject = monitor id) + opened alert job in the same tx; replays change nothing', async () => {
    const t = await tenant();
    const m = await down(t);
    expect(await sync(t, m.id, at(2000))).toEqual({ action: 'opened' });
    expect(await sync(t, m.id, at(2100))).toEqual({ action: 'replayed' });
    expect(await sync(t, m.id, at(2200))).toEqual({ action: 'replayed' });
    const inc = await incidents(t);
    expect(inc).toEqual([{ status: 'open', occurrence_count: 1, kind: 'monitor_down', subject_key: m.id, resolved_by: null }]);
    expect((await alertJobs(t)).map((j) => j.payload.transition)).toEqual(['opened']);
    const ev = (await q<{ last_evidence: Record<string, unknown> }>("SELECT last_evidence FROM incidents WHERE project_id = $1 AND kind = 'monitor_down'", [t.projectId]))[0]?.last_evidence;
    expect(ev).toMatchObject({ monitor: 'Health', last_result: 'fail', last_error: 'status_mismatch', last_status: 500 });
  });

  it('up → resolves it (auto) with exactly ONE recovery alert; a second up job does nothing', async () => {
    const t = await tenant();
    const m = await down(t);
    await sync(t, m.id, at(2000));
    await recordCheck(mon, await claim(m.id, at(61_000)), PASS, at(62_000));
    expect(await sync(t, m.id, at(63_000))).toEqual({ action: 'resolved' });
    expect(await sync(t, m.id, at(64_000))).toEqual({ action: 'noop' });
    expect(await incidents(t)).toEqual([expect.objectContaining({ status: 'resolved', resolved_by: 'auto' })]);
    expect((await alertJobs(t)).map((j) => j.payload.transition)).toEqual(['opened', 'resolved']);
  });

  it('order-free: a stale "down" job that runs AFTER recovery leaves no open incident (handler follows CURRENT state)', async () => {
    const t = await tenant();
    const m = await down(t);
    await recordCheck(mon, await claim(m.id, at(61_000)), PASS, at(62_000)); // up before any job ran
    expect(await sync(t, m.id, at(63_000))).toEqual({ action: 'noop' }); // the "down" job: monitor is up now
    expect(await incidents(t)).toEqual([]);
    expect(await alertJobs(t)).toEqual([]);
  });

  it('second outage = a NEW incident (new transition number); manual resolve is never reopened by replay', async () => {
    const t = await tenant();
    const m = await down(t);
    await sync(t, m.id, at(2000));
    await q("UPDATE incidents SET status = 'resolved', resolved_at = now(), resolved_by = 'user' WHERE project_id = $1", [t.projectId]);
    expect(await sync(t, m.id, at(2500))).toEqual({ action: 'replayed' }); // same outage, user already closed it
    expect(await incidents(t)).toHaveLength(1);
    await recordCheck(mon, await claim(m.id, at(61_000)), PASS, at(62_000));
    await recordCheck(mon, await claim(m.id, at(121_000)), FAIL, at(122_000));
    expect(await sync(t, m.id, at(123_000))).toEqual({ action: 'opened' });
    expect((await incidents(t)).map((i) => i.status)).toEqual(['resolved', 'open']);
  });

  it('unknown state and deleted monitors: nothing', async () => {
    const t = await tenant();
    const m = await make(t);
    expect(await sync(t, m.id, at(1000))).toEqual({ action: 'noop' });
    expect(await sync(t, randomUUID(), at(1000))).toBe('gone');
    const other = await tenant();
    expect(await sync(other, m.id, at(1000))).toBe('gone'); // another project's ctx cannot see it
  });

  it('customer text in evidence is scrubbed (name with a key and CR/LF)', async () => {
    const t = await tenant();
    const key = ['sk', 'live', 'ABCDEFGHIJKLMNOPQRSTUVWX'].join('_');
    const m = await down(t, { name: `prod ${key}\r\nBcc: x@y.zz` });
    await sync(t, m.id, at(2000));
    const ev = JSON.stringify((await q("SELECT last_evidence FROM incidents WHERE project_id = $1", [t.projectId]))[0]?.last_evidence);
    expect(ev).not.toContain(key);
    expect(ev).not.toMatch(/\\r|\\n/);
  });
});
