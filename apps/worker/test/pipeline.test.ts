import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimJobs, completeJob, reclaimExpired, releaseJob } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { createLogger, type Clock, type IngestRecord } from '@signal/shared';
import { detectHandler } from '../src/handlers';
import { processDelivery } from '../src/process';
import { createRunner } from '../src/runner';
import { alertTransitions, at, detectCtx, incidents, ingest, NOW, rec, uuid, verifiedRun, type Env, type Tenant } from './helpers';

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});

const tenant = (kind: 'test' | 'live' = 'test') => createTestTenant(env.api, kind);
const detect = (t: Tenant, deliveryId: string, now = NOW) =>
  processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId, ctx: detectCtx(now) });
const silent = createLogger({ level: 'silent', name: 'test' });

describe('detect job end-to-end (ingest → outbox job → runner → incident → alert job)', () => {
  it('failed delivery opens one incident; a later processed retry resolves it automatically; alerts exactly once each', async () => {
    const t = await tenant();
    const [d1, d2] = [uuid(), uuid()];
    await ingest(env, t, verifiedRun(d1, 'evt_1', 'failed', { error: { class: 'TypeError', message: 'cannot read id' }, duration_ms: 40 }));

    const clock: Clock = { now: () => NOW };
    const runner = createRunner({
      pool: env.worker, clock, logger: silent, workerId: 'w', leaseMs: 30_000, pollIntervalMs: 10, shutdownTimeoutMs: 2000,
      backoff: { baseMs: 10, capMs: 100 }, queues: { detect: { handler: detectHandler(env.worker, () => detectCtx()), concurrency: 4 } },
    });
    expect(await runner.tick()).toBe(1);
    await runner.stop();
    const [inc] = await incidents(env, t);
    expect(inc).toMatchObject({ kind: 'failed', subject_key: 'stripe:invoice.paid', status: 'open', occurrence_count: 1, basis: 'evidence', severity: 'high' });
    expect((await env.q("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'detect'", [t.projectId])).every((j) => j.status === 'done' || j.status === 'pending')).toBe(true);

    await ingest(env, t, verifiedRun(d2, 'evt_1', 'processed'));
    await detect(t, d2);
    expect((await incidents(env, t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect(await alertTransitions(env, t)).toEqual(['opened', 'resolved']);
  });

  it('every detector fires from real ingested data; synthetic is ignored', async () => {
    const t = await tenant();
    const unv = uuid(), sig = uuid(), env_ = uuid(), out = uuid(), syn = uuid(), gh = uuid();
    await ingest(env, t, [rec.start(unv), rec.finish(unv, 'processed')]); // never called verify
    await ingest(env, t, [rec.reject(sig)]);
    await ingest(env, t, [rec.start(env_), rec.verified(env_, 'evt_live', { livemode: true }), rec.finish(env_, 'processed', { signature: 'valid' })]); // live payload on a TEST key
    await ingest(env, t, [
      ...verifiedRun(out, 'evt_out', 'processed'),
      rec.call(out, 0, { timeout_set: false }), rec.call(out, 1, { host: 'b.example.com', outcome: 'timeout', ms: 9000 }),
      rec.call(out, 2, { host: 'c.example.com', outcome: 'http_error', status: 503 }), rec.call(out, 3, { host: 'd.example.com', ms: 6000 }),
    ]);
    await ingest(env, t, [rec.start(syn, { synthetic: true }), rec.finish(syn, 'failed')]);
    await ingest(env, t, [rec.start(gh, {}, 'github'), rec.verified(gh, 'gh_1', { event_type: 'push' }, 'github'), rec.finish(gh, 'processed', { signature: 'valid', duration_ms: 9000 }, 'github')]);
    for (const d of [unv, sig, env_, out, syn, gh]) await detect(t, d);
    const kinds = (await incidents(env, t)).map((i) => `${i.kind}|${i.subject_key}`).sort();
    expect(kinds).toEqual([
      'env_mismatch|stripe', 'outbound_http_error|c.example.com', 'outbound_no_timeout|api.example.com', 'outbound_slow|d.example.com',
      'outbound_timeout|b.example.com', 'signature_invalid|stripe', 'slow|github', 'unverified|stripe',
    ]);
  });

  it('double_processed: 2nd processed delivery of one verified event opens it; 3rd does not recount', async () => {
    const t = await tenant();
    const [a, b, c] = [uuid(), uuid(), uuid()];
    await ingest(env, t, verifiedRun(a, 'evt_pay', 'processed'));
    await detect(t, a);
    expect(await incidents(env, t)).toHaveLength(0);
    await ingest(env, t, verifiedRun(b, 'evt_pay', 'processed'));
    await detect(t, b);
    await detect(t, a); // the earlier job also sees 2 now: same link → no recount
    expect(await incidents(env, t)).toMatchObject([{ kind: 'double_processed', occurrence_count: 1, status: 'open' }]);
    await ingest(env, t, verifiedRun(c, 'evt_pay', 'processed'));
    await detect(t, c);
    expect((await incidents(env, t))[0]?.occurrence_count).toBe(1);
    // manual-only: stays open even though every delivery is "processed"
    expect((await incidents(env, t))[0]?.status).toBe('open');
  });

  it('forged event id from an unverified delivery cannot resolve or count against a real event (I5)', async () => {
    const t = await tenant();
    const [bad, forged] = [uuid(), uuid()];
    await ingest(env, t, verifiedRun(bad, 'evt_x', 'failed'));
    await detect(t, bad);
    // attacker-ish: same event id, signature never verified, "processed"
    await ingest(env, t, [rec.start(forged), rec.verified(forged, 'evt_x'), rec.finish(forged, 'processed', { signature: 'invalid' })]);
    await detect(t, forged);
    expect((await incidents(env, t)).find((i) => i.kind === 'failed')?.status).toBe('open');
  });

  it('detect for a purged/unknown delivery is a no-op', async () => {
    const t = await tenant();
    expect(await detect(t, uuid())).toMatchObject({ status: 'gone' });
  });

  it('tenant isolation: a job of project A cannot see or touch a delivery of project B', async () => {
    const a = await tenant();
    const b = await tenant();
    const d = uuid();
    await ingest(env, b, verifiedRun(d, 'evt_b', 'failed'));
    const r = await processDelivery(env.worker, { projectId: a.projectId, environmentId: b.environmentId, deliveryId: d, ctx: detectCtx() });
    expect(r.status).toBe('gone');
    expect(await incidents(env, a)).toHaveLength(0);
    expect(await incidents(env, b)).toHaveLength(0);
  });
});

// ---- order independence (I6) -------------------------------------------------------------------------------
type Step = { kind: 'ingest' | 'job'; n: number };
function interleavings(n: number): Step[][] {
  // all orders of 2n steps where ingest i precedes job i
  const out: Step[][] = [];
  const go = (cur: Step[], ing: number, jobs: boolean[]): void => {
    if (cur.length === 2 * n) { out.push(cur); return; }
    for (let i = 0; i < n; i++) {
      if (!cur.some((s) => s.kind === 'ingest' && s.n === i)) go([...cur, { kind: 'ingest', n: i }], ing + 1, jobs);
      else if (!cur.some((s) => s.kind === 'job' && s.n === i)) go([...cur, { kind: 'job', n: i }], ing, jobs);
    }
  };
  go([], 0, []);
  // dedupe identical sequences produced by the generator
  return [...new Map(out.map((o) => [o.map((s) => `${s.kind[0] ?? ''}${String(s.n)}`).join(','), o])).values()];
}

describe('auto-resolve is order-independent', () => {
  async function run(order: Step[], deliveries: { outcome: 'failed' | 'processed' }[]): Promise<Awaited<ReturnType<typeof incidents>>> {
    const t = await tenant();
    const ids = deliveries.map(() => uuid());
    for (const s of order) {
      const d = ids[s.n] ?? '';
      const o = deliveries[s.n]?.outcome ?? 'failed';
      if (s.kind === 'ingest') await ingest(env, t, verifiedRun(d, 'evt_o', o));
      else await detect(t, d);
    }
    return incidents(env, t);
  }

  it('failed + later processed retry: every interleaving ends with NO open incident', async () => {
    const orders = interleavings(2);
    expect(orders.length).toBeGreaterThan(5);
    for (const order of orders) {
      const rows = await run(order, [{ outcome: 'failed' }, { outcome: 'processed' }]);
      expect(rows.filter((r) => r.status !== 'resolved'), order.map((s) => `${s.kind}${String(s.n)}`).join(' ')).toEqual([]);
    }
  });

  it('failed, failed, processed: all 90 interleavings → no open incident; each resolved one is auto-resolved', async () => {
    const orders = interleavings(3);
    expect(orders.length).toBe(90);
    for (const order of orders) {
      const rows = await run(order, [{ outcome: 'failed' }, { outcome: 'failed' }, { outcome: 'processed' }]);
      expect(rows.filter((r) => r.status !== 'resolved'), order.map((s) => `${s.kind}${String(s.n)}`).join(' ')).toEqual([]);
      for (const r of rows) expect(r.resolved_by).toBe('auto');
    }
  }, 120_000);

  it('failed, failed (never recovers): every order → exactly ONE open incident with count 2', async () => {
    for (const order of interleavings(2)) {
      const rows = await run(order, [{ outcome: 'failed' }, { outcome: 'failed' }]);
      expect(rows, order.map((s) => `${s.kind}${String(s.n)}`).join(' ')).toMatchObject([{ status: 'open', occurrence_count: 2 }]);
    }
  });

  it('ingest of the recovery racing the detect job of the failure (30 trials, real concurrency) never leaves it open', async () => {
    for (let i = 0; i < 30; i++) {
      const t = await tenant();
      const [f, p] = [uuid(), uuid()];
      await ingest(env, t, verifiedRun(f, 'evt_race', 'failed'));
      await Promise.all([
        new Promise<void>((r) => setTimeout(r, Math.random() * 5)).then(() => ingest(env, t, verifiedRun(p, 'evt_race', 'processed'))),
        detect(t, f),
        detect(t, f),
      ]);
      await detect(t, p);
      const rows = await incidents(env, t);
      expect(rows.filter((r) => r.status !== 'resolved')).toEqual([]);
    }
  }, 120_000);
});

describe('concurrency + crash safety', () => {
  it('20 concurrent detect runs of the same delivery → 1 incident, count 1, one opened alert', async () => {
    const t = await tenant();
    const d = uuid();
    await ingest(env, t, verifiedRun(d, 'evt_c', 'failed'));
    await Promise.all(Array.from({ length: 20 }, () => detect(t, d)));
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 1, status: 'open' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened']);
  });

  it('20 distinct failed deliveries of one event type, detected concurrently → 1 incident, exact count 20', async () => {
    const t = await tenant();
    const ids = Array.from({ length: 20 }, () => uuid());
    for (const d of ids) await ingest(env, t, verifiedRun(d, `evt_${d}`, 'failed'));
    await Promise.all(ids.map((d) => detect(t, d)));
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 20, status: 'open' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened']);
  });

  it('crash mid-job: DB fault rolls the whole job back (no partial state); rerun after the fault is clean', async () => {
    const t = await tenant();
    const d = uuid();
    await ingest(env, t, verifiedRun(d, 'evt_crash', 'failed'));
    await env.db.admin.query(`CREATE OR REPLACE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
    await env.db.admin.query('CREATE TRIGGER boom_t BEFORE INSERT ON incident_links FOR EACH ROW EXECUTE FUNCTION boom()');
    try {
      await expect(detect(t, d)).rejects.toThrow(/injected/);
    } finally {
      await env.db.admin.query('DROP TRIGGER boom_t ON incident_links');
    }
    expect(await incidents(env, t)).toHaveLength(0);
    expect(await alertTransitions(env, t)).toEqual([]);
    await detect(t, d);
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 1 }]);
  });

  it('worker dies after committing but before completing: lease expires, job re-runs, state unchanged (idempotent)', async () => {
    const t = await tenant();
    const d = uuid();
    await ingest(env, t, verifiedRun(d, 'evt_die', 'failed'));
    const [job] = await claimMine(t, 'dying', NOW);
    if (!job) throw new Error('no detect job');
    await detect(t, d); // handler committed ...
    // ... process dies here: no completeJob. Other jobs claimed above also expire; fine.
    expect((await reclaimExpired(env.worker, { queue: 'detect', limit: 1000, now: at(5000) })).requeued).toBeGreaterThan(0);
    const [again] = await claimMine(t, 'second', at(5001));
    if (!again) throw new Error('job not re-claimable');
    expect(again.attempts).toBe(2);
    await detect(t, d, at(5002));
    expect(await completeJob(env.worker, again, at(5003))).toBe(true);
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 1, status: 'open' }]);
    expect(await alertTransitions(env, t)).toEqual(['opened']);
  });

  it('transient failure inside the handler → retried with backoff by the runner, then succeeds', async () => {
    const t = await tenant();
    const d = uuid();
    await ingest(env, t, verifiedRun(d, 'evt_retry', 'failed'));
    let calls = 0;
    const now = { v: NOW };
    const clock: Clock = { now: () => now.v };
    const base = detectHandler(env.worker, () => detectCtx(now.v));
    const runner = createRunner({
      pool: env.worker, clock, logger: silent, workerId: 'w', leaseMs: 30_000, pollIntervalMs: 10, shutdownTimeoutMs: 2000,
      backoff: { baseMs: 1000, capMs: 8000 }, random: () => 0.5,
      queues: { detect: { concurrency: 8, handler: async (job, c) => { if (job.projectId === t.projectId && ++calls === 1) throw new Error('flaky db'); await base(job, c); } } },
    });
    await runner.tick();
    await waitIdle(runner);
    const state1 = await env.q<{ status: string; run_after: Date; last_error: string }>("SELECT status, run_after, last_error FROM jobs WHERE project_id = $1 AND queue = 'detect'", [t.projectId]);
    expect(state1[0]).toMatchObject({ status: 'pending', last_error: 'Error: flaky db' });
    expect(await incidents(env, t)).toHaveLength(0);
    now.v = at(500); // backoff = 0.5 × 1000 → not yet due at +499
    now.v = at(499);
    await runner.tick(); await waitIdle(runner);
    expect(await incidents(env, t)).toHaveLength(0);
    now.v = at(501);
    await runner.tick(); await waitIdle(runner);
    expect(await incidents(env, t)).toMatchObject([{ occurrence_count: 1 }]);
    expect((await env.q("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'detect'", [t.projectId]))[0]?.status).toBe('done');
    await runner.stop();
  });
});

/** Claim from the shared detect queue but keep only this tenant's jobs (others are handed back untouched). */
async function claimMine(t: Tenant, workerId: string, now: Date) {
  const all = await claimJobs(env.worker, { queue: 'detect', limit: 1000, leaseMs: 1000, workerId, now });
  for (const j of all.filter((x) => x.projectId !== t.projectId)) await releaseJob(env.worker, j, now);
  return all.filter((x) => x.projectId === t.projectId);
}

async function waitIdle(r: { inflight(): number }): Promise<void> {
  for (let i = 0; i < 500 && r.inflight() > 0; i++) await new Promise((x) => setTimeout(x, 5));
  expect(r.inflight()).toBe(0);
}

export type { IngestRecord };
