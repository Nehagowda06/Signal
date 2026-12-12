import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getProbe, loadDiagnosisFacts, putProbe, withUserTx, type Pool } from '@signal/db';
import { createTestDatabase, createTestTenant, type TestDatabase } from '@signal/db/testing';
import { classifyProbe, createLogger, diagnose, type Clock } from '@signal/shared';
import { monitorHandler } from '../src/handlers';
import { createScheduler, type Scheduler } from '../src/monitor/scheduler';
import type { FetchOutcome, SafeFetch } from '../src/monitor/safe-fetch';
import { createRunner } from '../src/runner';

// P2.6: the endpoint probe runs through the SAME scheduler and safeFetch as a monitor, records what it saw, judges nothing, alerts nobody.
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
beforeEach(async () => {
  await db.admin.query('DELETE FROM monitors');
  await db.admin.query("DELETE FROM jobs WHERE queue = 'monitor'");
});

const silent = createLogger({ level: 'silent', name: 'test' });
type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const T0 = new Date('2026-12-10T12:00:00.000Z');
const clock: Clock = { now: () => T0 };
const answer = (status: number): FetchOutcome => ({ ok: true, status, ms: 20, bytes: 0, redirects: 0, body: null, encoded: false });
const noAnswer = (code: 'timeout' | 'dns_fail' | 'blocked_target'): FetchOutcome => ({ ok: false, code, ms: 20, status: null });

const setProbe = (t: Tenant, url = 'https://abc.example.com/functions/v1/stripe-webhook') =>
  withUserTx(api, t.userId, (tx) => putProbe(tx, { projectId: t.projectId, env: 'live', url, host: new URL(url).hostname, timeoutMs: 5000, intervalSeconds: 300, now: T0 }));
const scheduler = (fetcher: SafeFetch): Scheduler => createScheduler({
  pool: monPool, clock, logger: silent, fetcher, workerId: 'w', pollIntervalMs: 20, leaseMs: 60_000, claimBatch: 50, concurrency: 50, perHostConcurrency: 50,
  hostWaitMs: 2000, maxClaims: 3, shutdownTimeoutMs: 500,
});
const round = async (s: Scheduler): Promise<void> => { await s.tick(); await s.idle(); };
const makeDue = () => db.admin.query('UPDATE monitors SET next_run_at = $1', [T0.toISOString()]);
async function runCore(): Promise<void> {
  const runner = createRunner({
    pool: core, clock, logger: silent, workerId: 'core', leaseMs: 30_000, pollIntervalMs: 10, shutdownTimeoutMs: 2000, backoff: { baseMs: 10, capMs: 100 },
    queues: { monitor: { handler: monitorHandler(core, { clock, logger: silent }), concurrency: 4 } },
  });
  await runner.tick();
  await runner.stop();
}
const nothingAlerted = async (t: Tenant): Promise<void> => {
  expect((await db.admin.query('SELECT 1 FROM incidents WHERE project_id = $1', [t.projectId])).rowCount).toBe(0);
  expect((await db.admin.query("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId])).rowCount).toBe(0);
};
const seen = async (t: Tenant) => {
  const p = await withUserTx(api, t.userId, (tx) => getProbe(tx, { projectId: t.projectId, env: 'live' }));
  if (p === null) throw new Error('no probe');
  return p.checked;
};

describe('endpoint probe runs', () => {
  it.each([
    [200, 'reachable'], [405, 'reachable'], [401, 'gateway_auth'], [404, 'not_found'], [500, 'crashing'], [503, 'crashing'],
  ] as const)('answer %i is recorded as it was seen (%s), judged a pass, and nothing is opened', async (status, cls) => {
    const t = await createTestTenant(api, 'live');
    await setProbe(t);
    await makeDue();
    await round(scheduler(() => Promise.resolve(answer(status))));
    const c = await seen(t);
    expect(c).toMatchObject({ class: 'pass', status });
    expect(classifyProbe(c)).toBe(cls);
    await runCore();
    await nothingAlerted(t);
  });

  it.each([['timeout', 'unreachable'], ['dns_fail', 'unreachable']] as const)('no answer (%s) after ONE failure is seen as %s, and still opens nothing and alerts nobody', async (code, cls) => {
    const t = await createTestTenant(api, 'live');
    await setProbe(t);
    await makeDue();
    await round(scheduler(() => Promise.resolve(noAnswer(code))));
    const c = await seen(t);
    expect(c).toMatchObject({ class: 'fail', status: null, errorCode: code });
    expect(classifyProbe(c)).toBe(cls);
    await runCore(); // the state flipped to down: the monitor job runs and finds no incident to open
    await nothingAlerted(t);
    expect((await db.admin.query("SELECT state FROM monitors WHERE project_id = $1", [t.projectId])).rows[0]).toMatchObject({ state: 'down' });
  });

  it('a blocked target is "not judged", never blamed on the customer', async () => {
    const t = await createTestTenant(api, 'live');
    await setProbe(t, 'https://abc.example.com/hook');
    await makeDue();
    await round(scheduler(() => Promise.resolve(noAnswer('blocked_target'))));
    expect(classifyProbe(await seen(t))).toBe('not_judged');
    await nothingAlerted(t);
  });

  it('the diagnosis picks the recorded answer up end to end', async () => {
    const t = await createTestTenant(api, 'live');
    await setProbe(t);
    await makeDue();
    await round(scheduler(() => Promise.resolve(answer(404))));
    const d = diagnose(await withUserTx(api, t.userId, (tx) => loadDiagnosisFacts(tx, { projectId: t.projectId, env: 'live', now: T0 })));
    expect(d.scenario).toBe('never_any_event');
    expect(d.hypotheses[0]).toMatchObject({ id: 'endpoint_not_found', confidence: 'high' });
  });

  it('changing the URL drops an in-flight result of the old one (config version fence)', async () => {
    const t = await createTestTenant(api, 'live');
    await setProbe(t, 'https://abc.example.com/old');
    await makeDue();
    const s = scheduler(async () => {
      await setProbe(t, 'https://abc.example.com/new'); // user edits while the old fetch is in flight
      return answer(404);
    });
    await round(s);
    expect((await seen(t)).checkedAt).toBeNull();
  });
});
