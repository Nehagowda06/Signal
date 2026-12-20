import { applyBatch, listConfigState, processConfigJob, withIngestTx, withUserTx } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, type ConfigRecord, type DeployEnv, type EnvKind } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { at, incidents, ingest, uuid, type Env, type Tenant } from './helpers';

// P3.4 end to end on real Postgres: report with a deployment kind and addresses → config job → incidents → recovery.
let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
}, 120_000);
afterAll(async () => {
  await env.db.drop();
});

const tenant = (kind: EnvKind = 'live'): Promise<Tenant> => createTestTenant(env.api, kind);
const INSTANCE = uuid();
const names = (checked: string[], missing: string[], deploy_env?: DeployEnv): ConfigRecord =>
  ({ kind: 'config', sdk_instance: INSTANCE, checked, missing, ...(deploy_env === undefined ? {} : { deploy_env }) });
const addresses = (urls: ConfigRecord['urls'], deploy_env?: DeployEnv): ConfigRecord => ({ ...names([], [], deploy_env), urls });
const url = (label: string, host: string, scheme: 'http' | 'https' | 'other' = 'https') => ({ label, host, scheme });
const sync = (t: Tenant, now: Date) => processConfigJob(env.worker, { projectId: t.projectId, environmentId: t.environmentId, now });
const open = async (t: Tenant) => (await incidents(env, t)).filter((i) => i.status === 'open').map((i) => `${i.kind} ${i.subject_key}`).sort();

describe('names per deployment', () => {
  it('a preview copy without a variable and production with it do not flip each other', async () => {
    const t = await tenant();
    await ingest(env, t, [names(['A_KEY'], [], 'production')], at(0));
    await ingest(env, t, [names(['A_KEY'], ['A_KEY'], 'preview')], at(1000));
    await sync(t, at(2000));
    expect(await open(t)).toEqual(['env_var_missing preview:A_KEY']);
    await ingest(env, t, [names(['A_KEY'], [], 'production')], at(3000));
    await sync(t, at(4000));
    expect(await open(t)).toEqual(['env_var_missing preview:A_KEY']);
    await ingest(env, t, [names(['A_KEY'], [], 'preview')], at(5000));
    expect(await sync(t, at(6000))).toEqual({ opened: 0, resolved: 1 });
    expect(await open(t)).toEqual([]);
  });
  it('a development run is stored but opens nothing', async () => {
    const t = await tenant();
    await ingest(env, t, [names(['A_KEY'], ['A_KEY'], 'development')], at(0));
    expect(await sync(t, at(1000))).toEqual({ opened: 0, resolved: 0 });
  });
  it('after an SDK upgrade, the report that names its deployment replaces the old one', async () => {
    const t = await tenant();
    await ingest(env, t, [names(['A_KEY'], ['A_KEY'])], at(0));
    await sync(t, at(1000));
    await ingest(env, t, [names(['A_KEY'], [], 'production')], at(2000));
    expect(await sync(t, at(3000))).toEqual({ opened: 0, resolved: 1 });
    expect(await open(t)).toEqual([]);
  });
});

describe('addresses', () => {
  it('flags a localhost address in production, resolves when it is fixed, and a new wrong address opens again', async () => {
    const t = await tenant();
    await ingest(env, t, [addresses([url('APP_URL', 'localhost', 'http'), url('API_URL', 'api.example.com')], 'production')], at(0));
    expect(await sync(t, at(1000))).toEqual({ opened: 1, resolved: 0 });
    expect(await open(t)).toEqual(['config_url_suspect production:APP_URL']);
    const [{ last_evidence: evidence }] = await env.q<{ last_evidence: Record<string, string> }>(
      "SELECT last_evidence FROM incidents WHERE project_id = $1 AND kind = 'config_url_suspect'", [t.projectId]) as [{ last_evidence: Record<string, string> }];
    expect(evidence).toMatchObject({ label: 'APP_URL', host: 'localhost', deploy_env: 'production' });
    expect(fixGuide({ kind: 'config_url_suspect', evidence }).evidence.map((e) => e.key)).toContain('reason');

    await ingest(env, t, [addresses([url('APP_URL', 'localhost', 'http')], 'production')], at(2000)); // same report again
    expect(await sync(t, at(3000))).toEqual({ opened: 0, resolved: 0 });
    await ingest(env, t, [addresses([url('APP_URL', 'app.example.com')], 'production')], at(4000));
    expect(await sync(t, at(5000))).toEqual({ opened: 0, resolved: 1 });
    await ingest(env, t, [addresses([url('APP_URL', 'x.ngrok-free.app')], 'production')], at(6000));
    expect(await sync(t, at(7000))).toEqual({ opened: 1, resolved: 0 });
  });
  it('the same report in either order leaves the same state (the latest by server time wins)', async () => {
    const t = await tenant();
    await ingest(env, t, [addresses([url('APP_URL', 'app.example.com')], 'production')], at(5000));
    await ingest(env, t, [addresses([url('APP_URL', 'localhost')], 'production')], at(1000)); // older, arrives late
    await sync(t, at(6000));
    expect(await open(t)).toEqual([]);
  });
  it('the number of stored addresses is capped per environment, and what is dropped is counted', async () => {
    const t = await tenant();
    let dropped = 0;
    for (let batch = 0; batch < 6; batch++) {
      const many = Array.from({ length: 20 }, (_v, i) => url(`L${batch}_${i}`, 'a.example.com'));
      dropped += (await withIngestTx(env.api, t, (tx) => applyBatch(tx, [addresses(many, 'production')], { now: at(batch), maxEventTypesPerProject: 200, deliveriesPerDay: 100_000, strippedFields: 0, rejectedRecords: 0 }))).configOverflow;
    }
    expect(dropped).toBe(20);
    expect((await env.q<{ n: number }>('SELECT count(*)::int AS n FROM config_url_reports WHERE environment_id = $1', [t.environmentId]))[0]?.n).toBe(100);
  });
});

describe('secret-looking names under a public prefix', () => {
  it('opens once while set, resolves when no longer set', async () => {
    const t = await tenant();
    await ingest(env, t, [names(['NEXT_PUBLIC_STRIPE_SECRET_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'], [], 'production')], at(0));
    await sync(t, at(1000));
    expect(await open(t)).toEqual(['env_public_secret NEXT_PUBLIC_STRIPE_SECRET_KEY']);
    await ingest(env, t, [names(['NEXT_PUBLIC_STRIPE_SECRET_KEY'], ['NEXT_PUBLIC_STRIPE_SECRET_KEY'], 'production')], at(2000));
    await sync(t, at(3000));
    expect((await open(t)).filter((x) => x.startsWith('env_public_secret'))).toEqual([]);
  });
});

describe('tenancy (I1)', () => {
  it('another tenant sees none of the rows, through the dashboard or a worker', async () => {
    const a = await tenant();
    const b = await tenant();
    await ingest(env, a, [names(['A_KEY'], ['A_KEY'], 'preview'), addresses([url('APP_URL', 'localhost')], 'production')], at(0));
    const mine = await withUserTx(env.api, a.userId, (tx) => listConfigState(tx, { projectId: a.projectId, env: 'live' }));
    expect(mine.items).toMatchObject([{ name: 'A_KEY', deployEnv: 'preview', present: false }]);
    expect(mine.urls).toMatchObject([{ label: 'APP_URL', host: 'localhost', reason: 'local_host' }]);
    await expect(withUserTx(env.api, b.userId, (tx) => listConfigState(tx, { projectId: a.projectId, env: 'live' }))).rejects.toMatchObject({ code: 'not_found' });
  });
});
