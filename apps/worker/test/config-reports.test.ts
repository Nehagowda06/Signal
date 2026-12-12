import { applyBatch, processConfigJob, withIngestTx, type ApplyContext } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, type IngestRecord } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { at, incidents, ingest, uuid, verifiedRun, type Env, type Tenant } from './helpers';

// P2.5 environment-variable reports, end to end: real ingest (config record) → config job → incident → recovery.
let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
}, 120_000);
afterAll(async () => {
  await env.db.drop();
});

const tenant = (): Promise<Tenant> => createTestTenant(env.api, 'test');
const INSTANCE = uuid();
const config = (checked: string[], missing: string[], instance = INSTANCE): IngestRecord => ({ kind: 'config', sdk_instance: instance, checked, missing });
const sync = (t: Tenant, now: Date) => processConfigJob(env.worker, { projectId: t.projectId, environmentId: t.environmentId, now });
const live = async (t: Tenant) => (await incidents(env, t)).filter((i) => i.kind === 'env_var_missing');
const configJobs = (t: Tenant) => env.q<{ status: string }>("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'config'", [t.projectId]);
const alerts = async (t: Tenant): Promise<string[]> => (await env.q<{ transition: string }>(
  `SELECT j.payload->>'transition' AS transition FROM jobs j JOIN incidents i ON i.id = (j.payload->>'incident_id')::uuid
   WHERE j.project_id = $1 AND j.queue = 'alert' AND i.kind = 'env_var_missing'`, [t.projectId])).map((x) => x.transition).sort();
const rows = (t: Tenant) => env.q<{ name: string; present: boolean; missing_since: Date | null }>(
  'SELECT name, present, missing_since FROM config_reports WHERE environment_id = $1 ORDER BY name', [t.environmentId]);

describe('open and recover', () => {
  it('a missing name opens one high incident (evidence = the name), one alert; names that are set open nothing', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['STRIPE_SECRET_KEY', 'WEBHOOK_SECRET', 'SUPABASE_URL'], ['WEBHOOK_SECRET'])], at(0));
    expect((await configJobs(t)).map((j) => j.status)).toEqual(['pending']);
    expect(await sync(t, at(1000))).toEqual({ opened: 1, resolved: 0 });
    const [inc, ...rest] = await live(t);
    expect(rest).toEqual([]);
    expect(inc).toMatchObject({ kind: 'env_var_missing', subject_key: 'WEBHOOK_SECRET', status: 'open', severity: 'high', basis: 'evidence', confidence: 'high', occurrence_count: 1 });
    const last_evidence = (await env.q<{ last_evidence: Record<string, string> }>('SELECT last_evidence FROM incidents WHERE id = $1', [inc?.id]))[0]?.last_evidence ?? {};
    expect(Object.keys(last_evidence).sort()).toEqual(['name', 'reported_at']);
    expect(last_evidence).toMatchObject({ name: 'WEBHOOK_SECRET' });
    expect(fixGuide({ kind: 'env_var_missing', evidence: last_evidence }).code).toBe('ENV_VAR_MISSING');
    expect(await alerts(t)).toEqual(['opened']);
  });

  it('repeated reports of the same stretch are replays: one incident, one alert, one pending job; running the job twice changes nothing', async () => {
    const t = await tenant();
    for (const s of [0, 5, 10]) await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(s * 1000));
    expect(await configJobs(t)).toHaveLength(1); // deduped while pending
    await sync(t, at(20_000));
    await sync(t, at(21_000));
    expect(await live(t)).toHaveLength(1);
    expect((await live(t))[0]).toMatchObject({ occurrence_count: 1, status: 'open' });
    expect(await alerts(t)).toEqual(['opened']);
    expect((await rows(t))[0]?.missing_since?.getTime()).toBe(at(0).getTime()); // the stretch started at the FIRST missing report
  });

  it('set later → auto-resolved with one recovery alert; missing again → a NEW incident linked to the old one', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY', 'B_KEY'], ['A_KEY'])], at(0));
    await sync(t, at(1000));
    await ingest(env, t, [config(['A_KEY', 'B_KEY'], [])], at(60_000));
    expect(await sync(t, at(61_000))).toEqual({ opened: 0, resolved: 1 });
    expect((await live(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect(await alerts(t)).toEqual(['opened', 'resolved']);
    await ingest(env, t, [config(['A_KEY', 'B_KEY'], ['A_KEY'])], at(120_000));
    await sync(t, at(121_000));
    const all = await live(t);
    expect(all.map((i) => i.status)).toEqual(['resolved', 'open']);
    expect(all[1]?.previous_incident_id).toBe(all[0]?.id);
    expect(await alerts(t)).toEqual(['opened', 'opened', 'resolved']);
  });

  it('each missing name is its own incident; setting one resolves only that one', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY', 'B_KEY', 'C_KEY'], ['A_KEY', 'B_KEY'])], at(0));
    await sync(t, at(1000));
    expect((await live(t)).map((i) => i.subject_key).sort()).toEqual(['A_KEY', 'B_KEY']); // opened in one tx: same created_at, order by id is arbitrary
    await ingest(env, t, [config(['A_KEY'], [])], at(2000));
    await sync(t, at(3000));
    expect(Object.fromEntries((await live(t)).map((i) => [i.subject_key, i.status]))).toEqual({ A_KEY: 'resolved', B_KEY: 'open' });
  });

  it('two functions that check different names do not overwrite each other; the same name from two instances: the latest report wins', async () => {
    const t = await tenant();
    const f1 = uuid();
    const f2 = uuid();
    await ingest(env, t, [config(['STRIPE_KEY'], ['STRIPE_KEY'], f1)], at(0));
    await ingest(env, t, [config(['RESEND_KEY'], [], f2)], at(1000));
    await sync(t, at(2000));
    expect((await live(t)).map((i) => [i.subject_key, i.status])).toEqual([['STRIPE_KEY', 'open']]);
    await ingest(env, t, [config(['STRIPE_KEY'], [], f2)], at(3000)); // the other function sees it set
    await sync(t, at(4000));
    expect((await live(t))[0]?.status).toBe('resolved');
  });

  it('a manually resolved incident is not reopened by the same missing stretch; the next stretch opens a new one', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(0));
    await sync(t, at(1000));
    const [inc] = await live(t);
    await env.q("UPDATE incidents SET status = 'resolved', resolved_at = now(), resolved_by = 'user' WHERE id = $1", [inc?.id]);
    await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(5000)); // same stretch: still missing since at(0)
    await sync(t, at(6000));
    expect((await live(t)).map((i) => i.status)).toEqual(['resolved']);
    await ingest(env, t, [config(['A_KEY'], [])], at(7000));
    await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(8000));
    await sync(t, at(9000));
    expect((await live(t)).map((i) => i.status)).toEqual(['resolved', 'open']);
  });
});

describe('merge rules', () => {
  it('latest report wins by SERVER time, whatever the arrival order of what the server saw', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY'], [])], at(10_000)); // newer: set
    await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(0)); // older report arriving late: ignored
    expect(await rows(t)).toEqual([{ name: 'A_KEY', present: true, missing_since: null }]);
    await sync(t, at(20_000));
    expect(await live(t)).toEqual([]);
  });

  it('in one batch the later record wins per name', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY'], ['A_KEY']), config(['A_KEY'], [])], at(0));
    expect(await rows(t)).toEqual([{ name: 'A_KEY', present: true, missing_since: null }]);
  });

  it('bounded: at most 200 names per environment; extra new names are dropped and counted, known names keep updating', async () => {
    const t = await tenant();
    const ctx: ApplyContext = { now: at(0), maxEventTypesPerProject: 200, deliveriesPerDay: 100_000, strippedFields: 0, rejectedRecords: 0 };
    const batch = (from: number): IngestRecord[] => [config(Array.from({ length: 50 }, (_, i) => `V_${String(from + i).padStart(3, '0')}`), [])];
    for (const from of [0, 50, 100, 150]) await withIngestTx(env.api, t, (tx) => applyBatch(tx, batch(from), ctx));
    expect(await rows(t)).toHaveLength(200);
    const over = await withIngestTx(env.api, t, (tx) => applyBatch(tx, [config(['V_000', 'EXTRA_A', 'EXTRA_B'], ['V_000'])], { ...ctx, now: at(1000) }));
    expect(over).toMatchObject({ configOverflow: 2 });
    const after = await rows(t);
    expect(after).toHaveLength(200);
    expect(after.find((r) => r.name === 'V_000')).toMatchObject({ present: false });
    expect(after.some((r) => r.name.startsWith('EXTRA'))).toBe(false);
  }, 60_000);

  it('parallel batches for one environment: no deadlock, one row per name, a consistent end state', async () => {
    const t = await tenant();
    await Promise.all(Array.from({ length: 12 }, (_, i) => ingest(env, t, [config(['A_KEY', 'B_KEY', 'C_KEY'], i % 2 === 0 ? ['A_KEY'] : [])], at(i * 100))));
    const r = await rows(t);
    expect(r.map((x) => x.name)).toEqual(['A_KEY', 'B_KEY', 'C_KEY']);
    expect(r.every((x) => x.present === (x.missing_since === null))).toBe(true);
    await Promise.all([sync(t, at(5000)), sync(t, at(5001)), sync(t, at(5002))]);
    expect((await live(t)).length).toBeLessThanOrEqual(1);
  });

  it('atomic with the rest of the batch: over the delivery quota → nothing is stored, no job', async () => {
    const t = await tenant();
    const ctx: ApplyContext = { now: at(0), maxEventTypesPerProject: 200, deliveriesPerDay: 0, strippedFields: 0, rejectedRecords: 0 };
    await expect(withIngestTx(env.api, t, (tx) => applyBatch(tx, [config(['A_KEY'], ['A_KEY']), ...verifiedRun(uuid(), 'evt_1', 'processed')], ctx))).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect(await rows(t)).toEqual([]);
    expect(await configJobs(t)).toEqual([]);
  });

  it('a config-only batch needs no delivery and does not touch delivery data', async () => {
    const t = await tenant();
    await ingest(env, t, [config(['A_KEY'], ['A_KEY'])], at(0));
    expect(await env.q('SELECT 1 FROM deliveries WHERE environment_id = $1', [t.environmentId])).toEqual([]);
    expect(await env.q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'detect'", [t.projectId])).toEqual([]);
  });
});

describe('isolation', () => {
  it('same names in two projects stay apart: reports, incidents and recovery', async () => {
    const a = await tenant();
    const b = await tenant();
    await ingest(env, a, [config(['A_KEY'], ['A_KEY'])], at(0));
    await ingest(env, b, [config(['A_KEY'], ['A_KEY'])], at(0));
    await sync(a, at(1000));
    await sync(b, at(1000));
    await ingest(env, a, [config(['A_KEY'], [])], at(2000));
    await sync(a, at(3000));
    expect((await live(a))[0]?.status).toBe('resolved');
    expect((await live(b))[0]?.status).toBe('open');
    expect(await rows(b)).toEqual([expect.objectContaining({ name: 'A_KEY', present: false })]);
  });

  it('a sync run for one project cannot see another project\'s reports (RLS), even when handed its environment id', async () => {
    const a = await tenant();
    const b = await tenant();
    await ingest(env, b, [config(['B_ONLY'], ['B_ONLY'])], at(0));
    expect(await processConfigJob(env.worker, { projectId: a.projectId, environmentId: b.environmentId, now: at(1000) })).toEqual({ opened: 0, resolved: 0 });
    expect(await live(b)).toEqual([]);
  });
});
