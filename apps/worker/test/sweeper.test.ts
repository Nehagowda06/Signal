import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { processDelivery } from '../src/process';
import { providerGroups, sweepIncomplete } from '../src/sweeper';
import { alertTransitions, at, detectCtx, incidents, ingest, NOW, rec, SETTINGS, uuid, verifiedRun, type Env } from './helpers';

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});
// The sweeper scans ACROSS projects: isolate tests by emptying the evidence tables (tenants are per test).
beforeEach(async () => {
  await env.db.admin.query('TRUNCATE incident_links, incidents, jobs, delivery_calls, events, sdk_health, deliveries CASCADE');
});

const tenant = () => createTestTenant(env.api);
const DAY = 86_400_000;
const sweep = (now: Date, o: { batch?: number; maxBatches?: number; maxAgeMs?: number } = {}) =>
  sweepIncomplete(env.worker, { ctx: detectCtx(now), batch: o.batch ?? 50, maxBatches: o.maxBatches ?? 10, maxAgeMs: o.maxAgeMs ?? 7 * DAY });

// Deadlines (config table, see shared/providers.ts): github 3×10 s + 60 s grace = 90 s; resend 3×30 s + 60 s = 150 s; stripe/custom 300 s + 60 s = 360 s.
describe('per-provider deadline boundaries', () => {
  it.each([
    ['github', 90_000],
    ['resend', 150_000],
    ['stripe', 360_000],
    ['custom:acme', 360_000],
  ] as const)('%s: not at deadline, incomplete 1 ms after', async (provider, deadline) => {
    const t = await tenant();
    const d = uuid();
    await ingest(env, t, [rec.start(d, {}, provider)], NOW);
    expect((await sweep(at(deadline))).scanned).toBe(0); // age == deadline → not yet
    expect(await incidents(env, t)).toHaveLength(0);
    expect((await sweep(at(deadline + 1))).incidentsOpened).toBe(1);
    expect(await incidents(env, t)).toMatchObject([{ kind: 'incomplete', basis: 'hypothesis', confidence: 'medium', status: 'open', severity: 'high' }]);
  });

  it('group table is derived from the provider config, one extra group for custom:*', () => {
    expect(providerGroups(SETTINGS).map((g) => `${g.provider}:${String(g.deadlineMs)}`).sort()).toEqual(
      ['custom:%:360000', 'github:90000', 'resend:150000', 'stripe:360000'],
    );
  });
});

describe('sweeper behaviour', () => {
  it('idempotent: 5 sweeps (and a re-sweep) → 1 incident, count 1, 1 opened alert', async () => {
    const t = await tenant();
    await ingest(env, t, [rec.start(uuid())], NOW);
    for (let i = 0; i < 5; i++) await sweep(at(400_000 + i));
    const rows = await incidents(env, t);
    expect(rows).toMatchObject([{ occurrence_count: 1, status: 'open' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened']);
  });

  it('4 concurrent sweepers over 12 stuck deliveries → exact count 12, one incident', async () => {
    const t = await tenant();
    for (let i = 0; i < 12; i++) await ingest(env, t, [rec.start(uuid())], NOW);
    await Promise.all(Array.from({ length: 4 }, () => sweep(at(400_000))));
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 12, status: 'open' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened']);
  });

  it('a late finish resolves the incomplete incident (auto); finished deliveries are never flagged', async () => {
    const t = await tenant();
    const [stuck, fine] = [uuid(), uuid()];
    await ingest(env, t, [rec.start(stuck), rec.verified(stuck, 'evt_late')], NOW);
    await ingest(env, t, [rec.start(fine), rec.verified(fine, 'evt_fine'), rec.finish(fine, 'processed', { signature: 'valid' })], NOW);
    await sweep(at(400_000));
    expect(await incidents(env, t)).toHaveLength(1);
    await ingest(env, t, [rec.finish(stuck, 'processed', { signature: 'valid' })], at(401_000)); // telemetry was only delayed
    await processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId: stuck, ctx: detectCtx(at(401_000)) });
    expect(await incidents(env, t)).toMatchObject([{ status: 'resolved', resolved_by: 'auto' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened', 'resolved']);
    // replays: sweeping again does not reopen or recount
    await sweep(at(500_000));
    expect(await incidents(env, t)).toHaveLength(1);
  });

  it('reject records (invalid signature), synthetic deliveries and out-of-window rows are not incomplete', async () => {
    const t = await tenant();
    await ingest(env, t, [rec.reject(uuid())], NOW);
    await ingest(env, t, [rec.start(uuid(), { synthetic: true })], NOW);
    const old = uuid();
    await ingest(env, t, [rec.start(old)], at(-8 * DAY)); // older than the 7 d window
    const r = await sweep(NOW);
    expect(r.scanned).toBe(0);
    expect(await incidents(env, t)).toHaveLength(0);
    // ...but inside the window the same row IS found
    expect((await sweep(NOW, { maxAgeMs: 9 * DAY })).incidentsOpened).toBe(1);
  });

  it('confidence is LOW when sdk_health shows dropped telemetry; label stays Hypothesis', async () => {
    const t = await tenant();
    const inst = uuid();
    await ingest(env, t, [rec.start(uuid(), { sdk: { version: '0.1.0', runtime: 'node', instance: inst } }), { kind: 'sdk_health', sdk_instance: inst, dropped: 3, retried: 0 }], NOW);
    await sweep(at(400_000));
    expect(await incidents(env, t)).toMatchObject([{ kind: 'incomplete', basis: 'hypothesis', confidence: 'low' }]);
  });

  it('bounded work per sweep (batch × maxBatches), the rest is picked up by the next sweep; paging has no gaps/dups', async () => {
    const t = await tenant();
    for (let i = 0; i < 25; i++) await ingest(env, t, [rec.start(uuid())], at(i)); // distinct received times
    const first = await sweep(at(400_000), { batch: 10, maxBatches: 1 });
    expect(first.scanned).toBe(10);
    const rest = await sweep(at(400_000), { batch: 10, maxBatches: 10 });
    expect(rest.scanned).toBe(15);
    expect((await incidents(env, t))[0]?.occurrence_count).toBe(25);
    expect((await sweep(at(400_000))).scanned).toBe(0);
  });

  it('same timestamps across many rows still page without loss (keyset tiebreak)', async () => {
    const t = await tenant();
    for (let i = 0; i < 23; i++) await ingest(env, t, [rec.start(uuid())], NOW);
    const r = await sweep(at(400_000), { batch: 5, maxBatches: 20 });
    expect(r.scanned).toBe(23);
    expect((await incidents(env, t))[0]?.occurrence_count).toBe(23);
  });

  it('isolation: each project gets its own incident', async () => {
    const a = await tenant();
    const b = await tenant();
    await ingest(env, a, [rec.start(uuid())], NOW);
    await ingest(env, b, [rec.start(uuid())], NOW);
    await sweep(at(400_000));
    expect(await incidents(env, a)).toHaveLength(1);
    expect(await incidents(env, b)).toHaveLength(1);
    expect((await env.q('SELECT DISTINCT project_id FROM incidents WHERE environment_id = $1', [a.environmentId])).map((r) => r.project_id)).toEqual([a.projectId]);
  });

  it('a stuck delivery whose event later reaches processed is not opened (recovered before detection)', async () => {
    const t = await tenant();
    const [stuck, ok] = [uuid(), uuid()];
    await ingest(env, t, [rec.start(stuck), rec.verified(stuck, 'evt_same')], NOW);
    await ingest(env, t, verifiedRun(ok, 'evt_same', 'processed'), at(1000));
    const r = await sweep(at(400_000));
    expect(r.scanned).toBe(1);
    expect(await incidents(env, t)).toHaveLength(0);
  });
});
