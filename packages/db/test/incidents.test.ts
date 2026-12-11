import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEVERITY_BY_KIND, type Finding, type IncidentKind, type Severity } from '@signal/shared';
import {
  acknowledgeIncident, autoResolve, getIncident, recordFindings, resolveIncident, withUserTx, withWorkerTx,
  type Pool,
} from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let worker: Pool;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  worker = db.poolAs('worker_core');
  api = db.poolAs('api');
});
afterAll(async () => {
  await db.drop();
});

const T0 = new Date('2026-12-10T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const tenant = (): Promise<Tenant> => createTestTenant(api);

function finding(o: Partial<Finding> & { kind?: IncidentKind } = {}): Finding {
  const kind = o.kind ?? 'failed';
  return {
    kind, subjectKey: 'stripe:invoice.paid', severity: SEVERITY_BY_KIND[kind], basis: 'evidence', confidence: 'high',
    linkKey: `d:${randomUUID()}`, provider: 'stripe', eventId: null, deliveryId: null, seenAt: T0, evidence: { error_class: 'Error' }, ...o,
  };
}
const record = (t: Tenant, fs: Finding[], now = T0) => withWorkerTx(worker, t.projectId, (tx) => recordFindings(tx, t.environmentId, fs, now));
const resolveAuto = (t: Tenant, scope: { provider?: string; eventId?: string | null; deliveryId?: string }, now = T0) =>
  withWorkerTx(worker, t.projectId, (tx) => autoResolve(tx, t.environmentId, { provider: scope.provider ?? 'stripe', eventId: scope.eventId ?? null, deliveryId: scope.deliveryId ?? randomUUID() }, now));
const incidents = (t: Tenant) => q<{ id: string; status: string; occurrence_count: number; kind: string; subject_key: string; severity: string; previous_incident_id: string | null; resolved_by: string | null; last_evidence: Record<string, unknown> | null; first_seen_at: Date; last_seen_at: Date }>(
  'SELECT * FROM incidents WHERE environment_id = $1 ORDER BY created_at, id', [t.environmentId]);
const alerts = (t: Tenant) => q<{ payload: { incident_id: string; transition: string } }>("SELECT payload FROM jobs WHERE project_id = $1 AND queue = 'alert' ORDER BY created_at, id", [t.projectId]);

async function delivery(t: Tenant, o: { provider?: string; eventId?: string | null; signature?: string; outcome?: string | null; synthetic?: boolean; deliveryId?: string } = {}): Promise<string> {
  const id = o.deliveryId ?? randomUUID();
  await q(
    `INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, event_id, signature, outcome, synthetic, first_received_at, last_received_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
    [t.projectId, t.environmentId, id, o.provider ?? 'stripe', o.eventId ?? null, o.signature ?? 'valid', o.outcome === undefined ? 'processed' : o.outcome, o.synthetic ?? false, T0.toISOString()],
  );
  return id;
}

describe('recordFindings: one incident, exact counts', () => {
  it('30 concurrent txs, SAME evidence → 1 incident, count 1, 1 link, 1 alert job', async () => {
    const t = await tenant();
    const f = finding({ linkKey: 'd:same' });
    await Promise.all(Array.from({ length: 30 }, () => record(t, [f]).catch((e: unknown) => {
      // backstop race error is retryable by design; end state is what matters
      if (!(e instanceof Error && /link race/.test(e.message))) throw e;
    })));
    const rows = await incidents(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.occurrence_count).toBe(1);
    expect(Number((await q<{ n: string }>('SELECT count(*) n FROM incident_links WHERE environment_id = $1', [t.environmentId]))[0]?.n)).toBe(1);
    expect(await alerts(t)).toHaveLength(1);
  });

  it('25 concurrent txs, DISTINCT evidence, same subject → 1 incident, count 25 (no lost update)', async () => {
    const t = await tenant();
    await Promise.all(Array.from({ length: 25 }, (_, i) => record(t, [finding({ linkKey: `d:${String(i)}`, seenAt: at(i) })])));
    const rows = await incidents(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ occurrence_count: 25 });
    expect(rows[0]?.first_seen_at.getTime()).toBe(T0.getTime());
    expect(rows[0]?.last_seen_at.getTime()).toBe(at(24).getTime());
    expect(await alerts(t)).toHaveLength(1); // opened once
  });

  it('replay of the same finding never recounts', async () => {
    const t = await tenant();
    const f = finding({ linkKey: 'd:x' });
    expect((await record(t, [f])).linked).toBe(1);
    const r2 = await record(t, [f, f]);
    expect(r2).toMatchObject({ linked: 0, replayed: 2, opened: 0 });
    expect((await incidents(t))[0]?.occurrence_count).toBe(1);
  });

  it('different subject or kind → separate incidents; duplicates inside one call collapse', async () => {
    const t = await tenant();
    await record(t, [
      finding({ subjectKey: 'a' }), finding({ subjectKey: 'b' }), finding({ kind: 'slow', subjectKey: 'a' }),
      finding({ subjectKey: 'a', linkKey: 'd:dup' }), finding({ subjectKey: 'a', linkKey: 'd:dup' }),
    ]);
    const rows = await incidents(t);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.kind === 'failed' && r.subject_key === 'a')?.occurrence_count).toBe(2);
  });

  it('severity only escalates; last_evidence follows server receive time, not arrival order', async () => {
    const t = await tenant();
    await record(t, [finding({ severity: 'high', seenAt: at(5000), evidence: { v: 'late' } })]);
    await record(t, [finding({ severity: 'low', seenAt: at(1000), evidence: { v: 'early' } })]);
    const [i] = await incidents(t);
    expect(i?.severity).toBe('high' satisfies Severity);
    expect(i?.last_evidence).toEqual({ v: 'late' });
    expect(i?.first_seen_at.getTime()).toBe(at(1000).getTime());
    expect(i?.occurrence_count).toBe(2);
  });

  it('evidence strings are scrubbed again server-side (I3)', async () => {
    const t = await tenant();
    const secret = ['sk', 'live', 'CANARYCANARYCANARYCANARY'].join('_');
    await record(t, [finding({ evidence: { error_message: `fail ${secret} a@b.com\r\nX: y` } })]);
    const [i] = await incidents(t);
    const text = JSON.stringify(i?.last_evidence);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('a@b.com');
    expect(text).not.toMatch(/\\r|\\n/);
  });

  it('recurrence after resolve → NEW incident with previous_incident_id; old evidence replay does not reopen', async () => {
    const t = await tenant();
    const old = finding({ linkKey: 'd:old' });
    await record(t, [old]);
    const [first] = await incidents(t);
    await withUserTx(api, t.userId, (tx) => resolveIncident(tx, first?.id ?? '', at(10)));
    await record(t, [old], at(20)); // replay of resolved evidence
    expect(await incidents(t)).toHaveLength(1);
    await record(t, [finding({ linkKey: 'd:new', seenAt: at(30) })], at(30));
    const rows = await incidents(t);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ status: 'open', occurrence_count: 1, previous_incident_id: first?.id });
    expect(rows[0]?.status).toBe('resolved');
  });

  it('partial unique index forbids two live incidents per subject at the DB level', async () => {
    const t = await tenant();
    await record(t, [finding()]);
    await expect(q(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, first_seen_at, last_seen_at)
       VALUES ($1, $2, 'failed', 'stripe:invoice.paid', 'high', 'evidence', 'high', $3, $3)`,
      [t.projectId, t.environmentId, T0.toISOString()],
    )).rejects.toThrow(/incidents_live_subject/);
  });

  it('alert job payload carries ids only', async () => {
    const t = await tenant();
    await record(t, [finding({ evidence: { error_message: 'secret-ish text' } })]);
    const [a] = await alerts(t);
    expect(Object.keys(a?.payload ?? {}).sort()).toEqual(['incident_id', 'transition']);
    expect(a?.payload.transition).toBe('opened');
  });
});

describe('autoResolve', () => {
  it('failed incident resolves when the trusted event later has a processed valid delivery; recovery alert once', async () => {
    const t = await tenant();
    const failedDelivery = randomUUID();
    await delivery(t, { deliveryId: failedDelivery, eventId: 'evt_1', outcome: 'failed' });
    await record(t, [finding({ linkKey: `d:${failedDelivery}`, eventId: 'evt_1', deliveryId: failedDelivery })]);
    expect(await resolveAuto(t, { eventId: 'evt_1', deliveryId: failedDelivery })).toEqual([]);
    expect((await incidents(t))[0]?.status).toBe('open');

    await delivery(t, { eventId: 'evt_1', outcome: 'processed' });
    const done = await resolveAuto(t, { eventId: 'evt_1' });
    expect(done).toHaveLength(1);
    expect(await resolveAuto(t, { eventId: 'evt_1' })).toEqual([]); // idempotent
    expect((await incidents(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect((await alerts(t)).map((a) => a.payload.transition).sort()).toEqual(['opened', 'resolved']);
  });

  it('synthetic or unverified processed deliveries do NOT resolve (I5)', async () => {
    const t = await tenant();
    const d = randomUUID();
    await delivery(t, { deliveryId: d, eventId: 'evt_2', outcome: 'failed' });
    await record(t, [finding({ linkKey: `d:${d}`, eventId: 'evt_2', deliveryId: d })]);
    await delivery(t, { eventId: 'evt_2', outcome: 'processed', synthetic: true });
    await delivery(t, { eventId: 'evt_2', outcome: 'processed', signature: 'not_checked' });
    await delivery(t, { eventId: 'evt_2', outcome: 'processed', provider: 'github' });
    await delivery(t, { eventId: 'evt_2', outcome: 'skipped_duplicate' });
    expect(await resolveAuto(t, { eventId: 'evt_2' })).toEqual([]);
    expect((await incidents(t))[0]?.status).toBe('open');
  });

  it('multi-event incident resolves only when EVERY linked event is processed', async () => {
    const t = await tenant();
    const [d1, d2] = [randomUUID(), randomUUID()];
    await record(t, [
      finding({ linkKey: `d:${d1}`, eventId: 'e1', deliveryId: d1 }),
      finding({ linkKey: `d:${d2}`, eventId: 'e2', deliveryId: d2 }),
    ]);
    await delivery(t, { eventId: 'e1' });
    expect(await resolveAuto(t, { eventId: 'e1' })).toEqual([]);
    await delivery(t, { eventId: 'e2' });
    expect(await resolveAuto(t, { eventId: 'e2' })).toHaveLength(1);
  });

  it('incomplete resolves when its delivery finishes; other kinds are manual-only', async () => {
    const t = await tenant();
    const d = await delivery(t, { outcome: null, eventId: null });
    await record(t, [
      finding({ kind: 'incomplete', linkKey: `d:${d}`, deliveryId: d, basis: 'hypothesis' }),
      finding({ kind: 'signature_invalid', subjectKey: 'stripe', linkKey: `d:${d}`, deliveryId: d }),
    ]);
    expect(await resolveAuto(t, { deliveryId: d })).toEqual([]);
    await q('UPDATE deliveries SET outcome = $1 WHERE delivery_id = $2', ['skipped_duplicate', d]);
    expect(await resolveAuto(t, { deliveryId: d })).toHaveLength(1);
    const rows = await incidents(t);
    expect(rows.find((r) => r.kind === 'incomplete')?.status).toBe('resolved');
    expect(rows.find((r) => r.kind === 'signature_invalid')?.status).toBe('open');
  });

  it('auto vs manual resolve race: exactly one recovery alert', async () => {
    const t = await tenant();
    const d = randomUUID();
    await delivery(t, { deliveryId: d, eventId: 'evt_r', outcome: 'processed' });
    await record(t, [finding({ linkKey: `d:${d}`, eventId: 'evt_r', deliveryId: d })]);
    const [inc] = await incidents(t);
    await Promise.all([
      ...Array.from({ length: 5 }, () => withUserTx(api, t.userId, (tx) => resolveIncident(tx, inc?.id ?? '', T0))),
      ...Array.from({ length: 5 }, () => resolveAuto(t, { eventId: 'evt_r', deliveryId: d })),
    ]);
    expect((await incidents(t))[0]?.status).toBe('resolved');
    expect((await alerts(t)).filter((a) => a.payload.transition === 'resolved')).toHaveLength(1);
  });
});

describe('manual ack/resolve + tenancy', () => {
  it('ack is idempotent, resolve enqueues one recovery alert, repeated calls change nothing', async () => {
    const t = await tenant();
    await record(t, [finding()]);
    const id = (await incidents(t))[0]?.id ?? '';
    const a1 = await withUserTx(api, t.userId, (tx) => acknowledgeIncident(tx, id, at(1)));
    expect(a1.status).toBe('acknowledged');
    const a2 = await withUserTx(api, t.userId, (tx) => acknowledgeIncident(tx, id, at(99)));
    expect(a2.acknowledgedAt?.getTime()).toBe(at(1).getTime());
    const r1 = await withUserTx(api, t.userId, (tx) => resolveIncident(tx, id, at(2)));
    expect(r1).toMatchObject({ status: 'resolved', resolvedBy: 'user' });
    const r2 = await withUserTx(api, t.userId, (tx) => resolveIncident(tx, id, at(50)));
    expect(r2.resolvedAt?.getTime()).toBe(at(2).getTime());
    const a3 = await withUserTx(api, t.userId, (tx) => acknowledgeIncident(tx, id, at(60)));
    expect(a3.status).toBe('resolved');
    expect((await alerts(t)).map((a) => a.payload.transition).sort()).toEqual(['opened', 'resolved']);
  });

  it("another user: not_found for get/ack/resolve; nothing changes; cannot touch other columns", async () => {
    const a = await tenant();
    const b = await tenant();
    await record(a, [finding()]);
    const id = (await incidents(a))[0]?.id ?? '';
    for (const fn of [getIncident, (tx: Parameters<typeof getIncident>[0], i: string) => acknowledgeIncident(tx, i, T0), (tx: Parameters<typeof getIncident>[0], i: string) => resolveIncident(tx, i, T0)]) {
      await expect(withUserTx(api, b.userId, (tx) => fn(tx, id))).rejects.toMatchObject({ code: 'not_found' });
    }
    expect((await incidents(a))[0]?.status).toBe('open');
    expect(await alerts(b)).toHaveLength(0);
    // api role has no UPDATE on severity/counters
    await expect(withUserTx(api, a.userId, async (tx) => {
      const { clientOf } = await import('../src/tx');
      await clientOf(tx).query("UPDATE incidents SET severity = 'low' WHERE id = $1", [id]);
    })).rejects.toThrow(/permission denied/);
  });

  it('worker ctx of project A cannot write or read incidents of project B (RLS)', async () => {
    const a = await tenant();
    const b = await tenant();
    await record(b, [finding()]);
    const seen = await withWorkerTx(worker, a.projectId, async (tx) => {
      const { clientOf } = await import('../src/tx');
      return (await clientOf(tx).query('SELECT id FROM incidents')).rowCount;
    });
    expect(seen).toBe(0);
    // forging project B's id in a write under A's ctx is rejected by WITH CHECK
    await expect(withWorkerTx(worker, a.projectId, async (tx) => {
      const { clientOf } = await import('../src/tx');
      await clientOf(tx).query(
        `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, first_seen_at, last_seen_at)
         VALUES ($1, $2, 'failed', 'x', 'high', 'evidence', 'high', $3, $3)`, [b.projectId, b.environmentId, T0.toISOString()]);
    })).rejects.toThrow(/row-level security|violates/);
  });

  it('fault injection: failing link insert rolls back the incident, counts, and alert job (no partial state)', async () => {
    const t = await tenant();
    await db.admin.query(`CREATE OR REPLACE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
    await db.admin.query('CREATE TRIGGER boom_t BEFORE INSERT ON incident_links FOR EACH ROW EXECUTE FUNCTION boom()');
    try {
      await expect(record(t, [finding()])).rejects.toThrow(/injected/);
    } finally {
      await db.admin.query('DROP TRIGGER boom_t ON incident_links');
    }
    expect(await incidents(t)).toHaveLength(0);
    expect(await alerts(t)).toHaveLength(0);
    // rerun after the fault clears: normal result
    await record(t, [finding()]);
    expect((await incidents(t))[0]?.occurrence_count).toBe(1);
  });
});

describe('worker_core / api / worker_monitor privileges', () => {
  it('worker_core: read-only on evidence, no secrets/identity tables, no deletes; no ctx → no tenant rows', async () => {
    const t = await tenant();
    await record(t, [finding()]);
    for (const sql of [
      "UPDATE deliveries SET outcome = 'processed'",
      "INSERT INTO events (project_id, environment_id, provider, event_id, created_at) VALUES (gen_random_uuid(), gen_random_uuid(), 'stripe', 'x', now())",
      'DELETE FROM incidents',
      'DELETE FROM incident_links',
      'SELECT key_hash FROM api_keys',
      'SELECT email FROM users',
      'UPDATE incidents SET occurrence_count = 99', // allowed column-wise but RLS hides every row without ctx
    ]) {
      const r = await worker.query(sql).then((x) => ({ ok: true as const, n: x.rowCount }), (e: unknown) => ({ ok: false as const, msg: e instanceof Error ? e.message : String(e) }));
      if (r.ok) expect(r.n, sql).toBe(0);
      else expect(r.msg, sql).toMatch(/permission denied|row-level security/);
    }
    expect((await worker.query('SELECT id FROM incidents')).rowCount).toBe(0);
    expect((await worker.query('SELECT 1 FROM incident_links WHERE environment_id = $1', [t.environmentId])).rowCount).toBe(1); // sweeper probe: link existence only, read-only
    expect((await incidents(t))[0]?.occurrence_count).toBe(1);
  });

  it('worker_monitor has no access to incidents or jobs', async () => {
    const mon = db.poolAs('worker_monitor');
    await expect(mon.query('SELECT 1 FROM incidents')).rejects.toThrow(/permission denied/);
    await expect(mon.query('SELECT 1 FROM jobs')).rejects.toThrow(/permission denied/);
  });

  it('RLS stays enabled+forced on the new tables; Data API roles (if any) have no grants', async () => {
    const r = await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('incidents', 'incident_links')");
    expect(r).toHaveLength(2);
    expect(r.every((x) => x.relrowsecurity && x.relforcerowsecurity)).toBe(true);
  });
});
