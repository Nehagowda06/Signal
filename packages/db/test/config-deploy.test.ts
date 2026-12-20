import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withIngestTx, withUserTx, withWorkerTx, type Pool } from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

// P3.4 config_deploy_reports + config_url_reports: what each role may do (I1).
let db: TestDatabase;
let api: Pool;
let worker: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  worker = db.poolAs('worker_core');
}, 120_000);
afterAll(async () => {
  await db.drop();
});

type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => 'no error', (e: unknown) => (e as { code?: string }).code ?? String(e));
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const TABLES = {
  config_deploy_reports: (t: Tenant) => ({
    sql: "INSERT INTO config_deploy_reports (project_id, environment_id, deploy_env, name, present, reported_at, sdk_instance) VALUES ($1, $2, 'preview', 'A_KEY', true, now(), $3)",
    values: [t.projectId, t.environmentId, INSTANCE],
  }),
  config_url_reports: (t: Tenant) => ({
    sql: "INSERT INTO config_url_reports (project_id, environment_id, deploy_env, label, host, scheme, reported_at, changed_at, sdk_instance) VALUES ($1, $2, 'preview', 'APP_URL', 'a.example.com', 'https', now(), now(), $3)",
    values: [t.projectId, t.environmentId, INSTANCE],
  }),
};

describe.each(Object.keys(TABLES) as (keyof typeof TABLES)[])('%s', (table) => {
  const add = (t: Tenant) => db.admin.query(TABLES[table](t).sql, TABLES[table](t).values);
  const count = (rows: { rows: unknown[] }) => rows.rows.length;

  it('ingest, worker and dashboard each see their own project only; none may delete', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await add(a);
    await add(b);
    const read = `SELECT 1 FROM ${table}`;
    expect(count(await withIngestTx(api, a, (tx) => clientOf(tx).query(read)))).toBe(1);
    expect(count(await withWorkerTx(worker, a.projectId, (tx) => clientOf(tx).query(read)))).toBe(1);
    expect(count(await withUserTx(api, a.userId, (tx) => clientOf(tx).query(read)))).toBe(1);
    const other = TABLES[table](b);
    expect(await code(withIngestTx(api, a, (tx) => clientOf(tx).query(other.sql.replace("'preview'", "'production'"), other.values)))).toBe('42501');
    for (const run of [
      () => withIngestTx(api, a, (tx) => clientOf(tx).query(`DELETE FROM ${table}`)),
      () => withWorkerTx(worker, a.projectId, (tx) => clientOf(tx).query(`DELETE FROM ${table}`)),
      () => withUserTx(api, a.userId, (tx) => clientOf(tx).query(`DELETE FROM ${table}`)),
    ]) expect(await code(run())).toBe('42501');
  });
  it('a row cannot point at another project\'s environment, and goes with its project', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    expect(await code(add({ ...a, environmentId: b.environmentId }))).toBe('23503');
    await add(a);
    await db.admin.query('DELETE FROM projects WHERE id = $1', [a.projectId]);
    expect(count(await db.admin.query(`SELECT 1 FROM ${table} WHERE project_id = $1`, [a.projectId]))).toBe(0);
  });
});
