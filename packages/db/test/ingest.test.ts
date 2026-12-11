import { randomUUID } from 'node:crypto';
import { generateApiKey, hashApiKey, type IngestRecord } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyBatch, authenticateApiKey, createApiKey, createProject, ensureUser, recordQuotaHit, withIngestTx, withUserTx,
  type ApplyContext, type KeyIdentity, type Pool,
} from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
});
afterAll(async () => {
  await db.drop();
});

// Built at runtime: no key-shaped literal in the repo (GitHub push protection / gitleaks).
const FAKE_KEY = ['sk', 'live', 'ABCDEFGHIJKLMNOPQRSTUVWX'].join('_');
const NOW = new Date('2026-12-10T12:00:00.000Z');
const CTX: ApplyContext = { now: NOW, maxEventTypesPerProject: 200, deliveriesPerDay: 10_000, strippedFields: 0, rejectedRecords: 0 };
const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.admin.query<T>(sql, params)).rows;

async function mkTenant(env: 'test' | 'live' = 'test'): Promise<KeyIdentity> {
  const u = randomUUID();
  await ensureUser(api, { userId: u, email: null });
  const p = await withUserTx(api, u, (tx) => createProject(tx, { name: 'p', workflow: 'supabase', maxProjects: 5 }));
  const k = generateApiKey(env);
  await withUserTx(api, u, async (tx) => createApiKey(tx, { projectId: p.id, env, label: 'k', prefix: k.prefix, hash: await hashApiKey(k.raw) }));
  const id = await authenticateApiKey(api, k.raw);
  if (!id) throw new Error('auth failed');
  return id;
}
const apply = (id: KeyIdentity, recs: IngestRecord[], ctx: Partial<ApplyContext> = {}) =>
  withIngestTx(api, id, (tx) => applyBatch(tx, recs, { ...CTX, ...ctx }));

const start = (d: string, extra: Partial<Extract<IngestRecord, { kind: 'start' }>> = {}): IngestRecord => ({ kind: 'start', delivery_id: d, provider: 'stripe', ...extra });
const verified = (d: string, e: string, extra: Partial<Extract<IngestRecord, { kind: 'verified' }>> = {}): IngestRecord => ({
  kind: 'verified', delivery_id: d, provider: 'stripe', event_id: e, event_type: 'invoice.paid', livemode: false, ...extra,
});
const finish = (d: string, outcome: 'processed' | 'failed' | 'skipped_duplicate', extra: Partial<Extract<IngestRecord, { kind: 'finish' }>> = {}): IngestRecord => ({
  kind: 'finish', delivery_id: d, provider: 'stripe', outcome, ...extra,
});
const reject = (d: string): IngestRecord => ({ kind: 'reject', delivery_id: d, provider: 'stripe', reason: 'bad_signature' });

const count = async (table: string, id: KeyIdentity): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*) n FROM ${table} WHERE project_id = $1`, [id.projectId]))[0]?.n);

describe('merge + dedupe (I4, I5)', () => {
  it('start+verified+finish merge into one delivery, one event, one job, usage counted once', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    const r = await apply(id, [start(d, { release: 'v1' }), verified(d, 'evt_1'), finish(d, 'processed', { http_status_returned: 200, duration_ms: 12 })]);
    expect(r.newDeliveries).toBe(1);
    const [row] = await q('SELECT * FROM deliveries WHERE environment_id = $1', [id.environmentId]);
    expect(row).toMatchObject({ provider: 'stripe', event_id: 'evt_1', signature: 'valid', outcome: 'processed', http_status_returned: 200, release: 'v1', conflict: false, env_mismatch: false });
    expect(await count('events', id)).toBe(1);
    expect(await count('jobs', id)).toBe(1);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 1 });
  });

  it('telemetry retry (same records again) is a no-op: counters, jobs, rows unchanged', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    const recs = [start(d), verified(d, 'evt_r'), finish(d, 'processed')];
    await apply(id, recs);
    const r2 = await apply(id, recs);
    expect(r2.newDeliveries).toBe(0);
    expect(await count('deliveries', id)).toBe(1);
    expect(await count('events', id)).toBe(1);
    expect(await count('jobs', id)).toBe(1);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 1 });
  });

  it('provider redelivery (same event_id, new delivery_id) = 1 event, 2 deliveries', async () => {
    const id = await mkTenant();
    await apply(id, [verified(randomUUID(), 'evt_dup'), verified(randomUUID(), 'evt_dup')]);
    expect(await count('events', id)).toBe(1);
    expect(await count('deliveries', id)).toBe(2);
  });

  it('invalid signature: reject creates no event; forged id cannot touch a real event', async () => {
    const id = await mkTenant();
    const real = randomUUID();
    await apply(id, [verified(real, 'evt_real', { event_type: 'invoice.paid' })]);
    await apply(id, [reject(randomUUID()), finish(randomUUID(), 'processed', { signature: 'invalid' }), finish(randomUUID(), 'processed')]);
    const ev = await q('SELECT event_id, event_type FROM events WHERE project_id = $1', [id.projectId]);
    expect(ev).toEqual([{ event_id: 'evt_real', event_type: 'invoice.paid' }]);
    expect(await count('deliveries', id)).toBe(4);
  });

  it('verified + reject on one delivery → invalid wins, event removed, in either order', async () => {
    for (const order of [0, 1]) {
      const id = await mkTenant();
      const d = randomUUID();
      const recs = [verified(d, 'evt_x'), reject(d)];
      if (order === 1) recs.reverse();
      await apply(id, recs);
      expect((await q('SELECT signature FROM deliveries WHERE environment_id = $1', [id.environmentId]))[0]).toMatchObject({ signature: 'invalid' });
      expect(await count('events', id)).toBe(0);
    }
  });

  it('later invalidation removes an event only if no other valid delivery backs it', async () => {
    const id = await mkTenant();
    const [a, b] = [randomUUID(), randomUUID()];
    await apply(id, [verified(a, 'evt_s'), verified(b, 'evt_s')]);
    await apply(id, [reject(a)]);
    expect(await count('events', id)).toBe(1);
    await apply(id, [reject(b)]);
    expect(await count('events', id)).toBe(0);
  });

  it('livemode ≠ key env is flagged, never rerouted (I2)', async () => {
    const id = await mkTenant('test');
    const d = randomUUID();
    await apply(id, [verified(d, 'evt_l', { livemode: true })]);
    const [row] = await q('SELECT env_mismatch, environment_id FROM deliveries WHERE project_id = $1', [id.projectId]);
    expect(row).toMatchObject({ env_mismatch: true, environment_id: id.environmentId });
  });

  it('conflicts: smallest identity value wins + flag; outcome failed > processed; never dropped', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    await apply(id, [verified(d, 'evt_b'), verified(d, 'evt_a'), finish(d, 'processed', { duration_ms: 5 }), finish(d, 'failed', { duration_ms: 9, error: { code: 'boom' } })]);
    const [row] = await q('SELECT event_id, outcome, duration_ms, error_code, conflict FROM deliveries WHERE project_id = $1', [id.projectId]);
    expect(row).toEqual({ event_id: 'evt_a', outcome: 'failed', duration_ms: 9, error_code: 'boom', conflict: true });
    expect((await q('SELECT event_id FROM events WHERE project_id = $1', [id.projectId])).map((r) => r.event_id)).toEqual(['evt_a']);
  });

  it('finish tie (same outcome, different payload) → same winner in both orders', async () => {
    const winners: unknown[] = [];
    for (const flip of [false, true]) {
      const id = await mkTenant();
      const d = randomUUID();
      const recs = [finish(d, 'processed', { duration_ms: 1 }), finish(d, 'processed', { duration_ms: 2 })];
      await apply(id, flip ? recs.reverse() : recs);
      winners.push((await q('SELECT duration_ms, finish_canon FROM deliveries WHERE project_id = $1', [id.projectId]))[0]);
    }
    expect(winners[0]).toEqual(winners[1]);
  });

  it('error.message is scrubbed server-side and capped (I3)', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    await apply(id, [finish(d, 'failed', { error: { message: `boom Bearer abc.def.ghi ${FAKE_KEY} ` + 'z '.repeat(900) } })]);
    const [row] = await q<{ error_message: string }>('SELECT error_message FROM deliveries WHERE project_id = $1', [id.projectId]);
    expect(row?.error_message).not.toMatch(/sk_live|Bearer abc/);
    expect(row?.error_message).not.toContain(FAKE_KEY);
    expect(row?.error_message.length).toBeLessThanOrEqual(500);
  });

  it('client start time out of bounds → dropped + flagged (I13)', async () => {
    const id = await mkTenant();
    const [ok, old, future] = [randomUUID(), randomUUID(), randomUUID()];
    await apply(id, [
      start(ok, { started_at: '2026-12-10T11:59:00.000Z' }),
      start(old, { started_at: '2020-01-01T00:00:00.000Z' }),
      start(future, { started_at: '2027-01-01T00:00:00.000Z' }),
    ]);
    const rows = await q<{ delivery_id: string; started_at: Date | null; clock_suspect: boolean }>('SELECT delivery_id, started_at, clock_suspect FROM deliveries WHERE project_id = $1', [id.projectId]);
    const by = Object.fromEntries(rows.map((r) => [r.delivery_id, r]));
    expect(by[ok]).toMatchObject({ clock_suspect: false });
    expect(by[ok]?.started_at).not.toBeNull();
    expect(by[old]).toMatchObject({ started_at: null, clock_suspect: true });
    expect(by[future]).toMatchObject({ started_at: null, clock_suspect: true });
  });

  it('calls union by seq; conflicting duplicate flagged, smallest canon wins; sdk_health merges by GREATEST', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    const inst = randomUUID();
    const call = (seq: number, ms: number): IngestRecord => ({ kind: 'call', delivery_id: d, provider: 'stripe', seq, method: 'GET', host: 'api.example.com', ms, timeout_set: true, outcome: 'ok' });
    await apply(id, [call(0, 5), call(1, 7), call(0, 6), { kind: 'sdk_health', sdk_instance: inst, dropped: 3, retried: 1 }]);
    await apply(id, [{ kind: 'sdk_health', sdk_instance: inst, dropped: 2, retried: 4, last_error_code: 'net' }]);
    const calls = await q('SELECT seq, conflict FROM delivery_calls WHERE project_id = $1 ORDER BY seq', [id.projectId]);
    expect(calls).toEqual([{ seq: 0, conflict: true }, { seq: 1, conflict: false }]);
    expect((await q('SELECT dropped, retried, last_error_code FROM sdk_health WHERE project_id = $1', [id.projectId]))[0]).toEqual({ dropped: 3, retried: 4, last_error_code: 'net' });
  });
});

// Seeded PRNG: reproducible shuffles.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

describe('order-independence (I6, property)', () => {
  it('any permutation + duplication + batching of the same records ⇒ identical merged state', async () => {
    const [d1, d2, d3] = [randomUUID(), randomUUID(), randomUUID()];
    const inst = randomUUID();
    const recs: IngestRecord[] = [
      start(d1, { release: 'r1', sdk: { version: '1.0.0', runtime: 'node', instance: inst } }), verified(d1, 'evt_1'), finish(d1, 'processed', { duration_ms: 5, steps: [{ name: 'db', ok: true, ms: 2 }] }),
      start(d2), verified(d2, 'evt_1', { event_type: 'invoice.paid', provider_created: 1_765_000_000, api_version: '2026-01-01' }), finish(d2, 'processed', { duration_ms: 7 }), finish(d2, 'failed', { duration_ms: 9, error: { code: 'x' } }),
      verified(d3, 'evt_9', { provider_created: 1_765_000_100 }), verified(d3, 'evt_9', { api_version: '2026-02-01' }), reject(d3), start(d3, { synthetic: true }),
      { kind: 'call', delivery_id: d1, provider: 'stripe', seq: 0, method: 'POST', host: 'a.example.com', ms: 3, timeout_set: false, outcome: 'ok' },
      { kind: 'call', delivery_id: d1, provider: 'stripe', seq: 0, method: 'POST', host: 'a.example.com', ms: 4, timeout_set: false, outcome: 'ok' },
      { kind: 'sdk_health', sdk_instance: inst, dropped: 1, retried: 0 }, { kind: 'sdk_health', sdk_instance: inst, dropped: 4, retried: 2 },
    ];
    const snap = async (id: KeyIdentity): Promise<unknown> => ({
      deliveries: await q(
        `SELECT delivery_id, provider, event_id, event_type, livemode, signature, outcome, duration_ms, http_status_returned, error_code, steps, finish_canon,
                release, synthetic, conflict, env_mismatch, sdk_instance, provider_created_at, api_version FROM deliveries WHERE project_id = $1 ORDER BY delivery_id`, [id.projectId]),
      events: await q('SELECT provider, event_id, event_type, livemode, provider_created_at, api_version FROM events WHERE project_id = $1 ORDER BY event_id', [id.projectId]),
      calls: await q('SELECT delivery_id, seq, ms, conflict, canon FROM delivery_calls WHERE project_id = $1 ORDER BY delivery_id, seq', [id.projectId]),
      health: await q('SELECT sdk_instance, dropped, retried FROM sdk_health WHERE project_id = $1', [id.projectId]),
      usage: await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]),
      jobs: await count('jobs', id),
    });
    const baseline = await mkTenant();
    await apply(baseline, recs);
    const expected = await snap(baseline);
    const toRows = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_k, v: unknown) => v)) as unknown;
    // delivery_ids differ per tenant? No: ids are fixed above, tenants differ only by environment → compare as is.
    for (let seed = 1; seed <= 25; seed++) {
      const rand = rng(seed);
      const pool = [...recs, ...recs.filter(() => rand() < 0.4)]; // duplicates
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pool[i], pool[j]] = [pool[j] as IngestRecord, pool[i] as IngestRecord];
      }
      const id = await mkTenant();
      for (let i = 0; i < pool.length; ) {
        const n = 1 + Math.floor(rand() * 5);
        await apply(id, pool.slice(i, i + n));
        i += n;
      }
      expect(toRows(await snap(id)), `seed ${seed}`).toEqual(toRows(expected));
    }
  });
});

describe('concurrency (real Postgres)', () => {
  it('50 parallel deliveries of ONE event → 1 event row, 50 deliveries, exact counters, no errors', async () => {
    const id = await mkTenant();
    const res = await Promise.allSettled(Array.from({ length: 50 }, () => {
      const d = randomUUID();
      return apply(id, [start(d), verified(d, 'evt_race'), finish(d, 'processed')]);
    }));
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(await count('events', id)).toBe(1);
    expect(await count('deliveries', id)).toBe(50);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 50 });
    expect(await count('jobs', id)).toBe(50);
  });

  it('30 parallel replays of the SAME delivery → 1 row, counter 1, 1 job', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    const recs = [start(d), verified(d, 'evt_same'), finish(d, 'processed')];
    const res = await Promise.allSettled(Array.from({ length: 30 }, () => apply(id, recs)));
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(res.map((r) => (r.status === 'fulfilled' ? r.value.newDeliveries : 0)).reduce((a, b) => a + b, 0)).toBe(1);
    expect(await count('deliveries', id)).toBe(1);
    expect(await count('jobs', id)).toBe(1);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 1 });
  });

  it('overlapping batches with shuffled delivery order do not deadlock', async () => {
    const id = await mkTenant();
    const ds = Array.from({ length: 8 }, () => randomUUID());
    const mk = (seed: number): IngestRecord[] => {
      const rand = rng(seed);
      return ds.map((d) => ({ d, k: rand() })).sort((a, b) => a.k - b.k).flatMap(({ d }) => [verified(d, 'evt_o'), finish(d, 'processed')]);
    };
    const res = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => apply(id, mk(i))));
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(await count('deliveries', id)).toBe(8);
    expect(await count('events', id)).toBe(1);
  });
});

describe('limits (I14)', () => {
  it('event-type cap: overflow maps to __other and is counted', async () => {
    const id = await mkTenant();
    const types = ['a.one', 'b.two', 'c.three', 'd.four', 'e.five'];
    const r = await apply(id, types.map((t) => verified(randomUUID(), `evt_${t}`, { event_type: t })), { maxEventTypesPerProject: 3 });
    expect(r.eventTypeOverflow).toBe(2);
    const rows = await q<{ event_type: string }>('SELECT event_type FROM deliveries WHERE project_id = $1', [id.projectId]);
    expect(rows.filter((x) => x.event_type === '__other')).toHaveLength(2);
    expect(await count('event_types', id)).toBe(3);
    expect((await q('SELECT event_type_overflow FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ event_type_overflow: 2 });
  });

  it('quota: over limit → quota_exceeded, NOTHING committed; replay of existing deliveries still ok; hit counted', async () => {
    const id = await mkTenant();
    const first = Array.from({ length: 3 }, () => start(randomUUID()));
    await apply(id, first, { deliveriesPerDay: 5 });
    const more = Array.from({ length: 3 }, () => start(randomUUID()));
    await expect(apply(id, more, { deliveriesPerDay: 5 })).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect(await count('deliveries', id)).toBe(3);
    expect(await count('jobs', id)).toBe(3);
    await expect(apply(id, first, { deliveriesPerDay: 5 })).resolves.toMatchObject({ newDeliveries: 0 });
    await recordQuotaHit(api, id, NOW);
    expect((await q('SELECT deliveries, quota_hits FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 3, quota_hits: 1 });
  });

  it('stripped/rejected counters are visible', async () => {
    const id = await mkTenant();
    await apply(id, [start(randomUUID())], { strippedFields: 4, rejectedRecords: 2 });
    expect((await q('SELECT stripped_fields, rejected_records FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ stripped_fields: 4, rejected_records: 2 });
  });
});

describe('tenant isolation (I1)', () => {
  it('same delivery_id in two projects: separate rows; each ctx sees only its own', async () => {
    const [a, b] = [await mkTenant(), await mkTenant()];
    const d = randomUUID();
    await apply(a, [verified(d, 'evt_t', { event_type: 'a.type' })]);
    await apply(b, [verified(d, 'evt_t', { event_type: 'b.type' })]);
    expect(await count('deliveries', a)).toBe(1);
    expect(await count('deliveries', b)).toBe(1);
    const seen = await withIngestTx(api, b, (tx) => clientOf(tx).query<{ event_type: string }>('SELECT event_type FROM deliveries'));
    expect(seen.rows).toEqual([{ event_type: 'b.type' }]);
    const evs = await withIngestTx(api, a, (tx) => clientOf(tx).query<{ event_type: string }>('SELECT event_type FROM events'));
    expect(evs.rows).toEqual([{ event_type: 'a.type' }]);
  });

  it('RLS blocks writing another project\'s rows even with hand-written SQL', async () => {
    const [a, b] = [await mkTenant(), await mkTenant()];
    await expect(withIngestTx(api, a, (tx) => clientOf(tx).query(
      `INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, first_received_at, last_received_at) VALUES ($1, $2, $3, 'stripe', now(), now())`,
      [b.projectId, b.environmentId, randomUUID()],
    ))).rejects.toThrow(/row-level security|foreign key/);
    expect(await count('deliveries', b)).toBe(0);
    const upd = await withIngestTx(api, a, (tx) => clientOf(tx).query("UPDATE deliveries SET provider = 'github'"));
    expect(upd.rowCount).toBe(0);
  });

  it('env isolation: test key data never lands in live env', async () => {
    const t = await mkTenant('test');
    await apply(t, [verified(randomUUID(), 'evt_e')]);
    const rows = await q<{ kind: string }>('SELECT e.kind FROM deliveries d JOIN environments e ON e.id = d.environment_id WHERE d.project_id = $1', [t.projectId]);
    expect(rows).toEqual([{ kind: 'test' }]);
  });

  it('api role cannot read jobs and cannot delete deliveries', async () => {
    const id = await mkTenant();
    await apply(id, [start(randomUUID())]);
    await expect(withIngestTx(api, id, (tx) => clientOf(tx).query('SELECT * FROM jobs'))).rejects.toThrow(/permission denied/);
    await expect(withIngestTx(api, id, (tx) => clientOf(tx).query('DELETE FROM deliveries'))).rejects.toThrow(/permission denied/);
  });
});

describe('failure atomicity (I7)', () => {
  it.each(['events', 'delivery_calls', 'sdk_health', 'jobs', 'daily_usage'])('fault in %s → nothing committed, error surfaces', async (table) => {
    const id = await mkTenant();
    const fn = `fail_${table}`;
    await db.admin.query(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected %', TG_TABLE_NAME; END $$`);
    const d = randomUUID();
    const recs: IngestRecord[] = [
      start(d), verified(d, 'evt_f'), finish(d, 'processed'),
      { kind: 'call', delivery_id: d, provider: 'stripe', seq: 0, method: 'GET', host: 'a.example.com', ms: 1, timeout_set: true, outcome: 'ok' },
      { kind: 'sdk_health', sdk_instance: randomUUID(), dropped: 1, retried: 0 },
    ];
    // Trigger scoped to this tenant's rows only (parallel-safe: other suites/tests keep working).
    await db.admin.query(`CREATE TRIGGER ${fn}_t BEFORE INSERT ON ${table} FOR EACH ROW WHEN (NEW.project_id = '${id.projectId}') EXECUTE FUNCTION ${fn}()`);
    try {
      await expect(apply(id, recs)).rejects.toThrow(/injected/);
    } finally {
      await db.admin.query(`DROP TRIGGER ${fn}_t ON ${table}`);
    }
    for (const t of ['deliveries', 'events', 'delivery_calls', 'sdk_health', 'jobs', 'daily_usage']) expect(await count(t, id), t).toBe(0);
    await expect(apply(id, recs)).resolves.toMatchObject({ newDeliveries: 1 }); // retry after the fault heals
  });

  it('connection killed mid-batch → rolled back, retry succeeds, counters exact', async () => {
    const id = await mkTenant();
    const d = randomUUID();
    const recs = [start(d), verified(d, 'evt_k'), finish(d, 'processed')];
    const killer = setInterval(() => {
      void db.admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = current_user AND false").catch(() => undefined);
    }, 1000);
    clearInterval(killer);
    // Hold the batch open inside the tx, kill its backend, expect nothing persisted.
    await expect(withIngestTx(api, id, async (tx) => {
      await applyBatch(tx, recs, CTX);
      const pid = (await clientOf(tx).query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      await db.admin.query('SELECT pg_terminate_backend($1)', [pid]);
      await clientOf(tx).query('SELECT 1');
    }, { maxAttempts: 1 })).rejects.toBeDefined();
    expect(await count('deliveries', id)).toBe(0);
    expect(await count('jobs', id)).toBe(0);
    await expect(apply(id, recs)).resolves.toMatchObject({ newDeliveries: 1 });
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [id.projectId]))[0]).toMatchObject({ deliveries: 1 });
  });
});
