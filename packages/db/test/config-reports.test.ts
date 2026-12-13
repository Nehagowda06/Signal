import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listConfigReports, withIngestTx, withUserTx, withWorkerTx, type Pool } from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

// P2.5 config_reports: constraints and what each role may do. (Merge and incident behaviour: apps/worker/test/config-reports.test.ts.)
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
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const insert = (t: Tenant, name: string, present = true, since: string | null = null) =>
  db.admin.query('INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, missing_since, sdk_instance) VALUES ($1, $2, $3, $4, now(), $5, $6)',
    [t.projectId, t.environmentId, name, present, since, INSTANCE]);

describe('constraints', () => {
  it.each([
    ['empty name', ''],
    ['name with a space', 'A B'],
    ['name starting with a digit', '1ABC'],
    ['name with a dash', 'A-B'],
    ['name over 100 characters', 'A'.repeat(101)],
  ])('refuses %s', async (_n, name) => {
    const t = await createTestTenant(api);
    expect(await code(insert(t, name))).toBe('23514');
  });
  it('accepts a 100-character name and lower case; one row per (environment, name)', async () => {
    const t = await createTestTenant(api);
    await insert(t, 'A'.repeat(100));
    await insert(t, 'lower_case_ok');
    expect(await code(insert(t, 'lower_case_ok'))).toBe('23505');
  });
  it('present and missing_since agree (a missing name has a start, a present one has none)', async () => {
    const t = await createTestTenant(api);
    expect(await code(insert(t, 'A_KEY', false, null))).toBe('23514');
    expect(await code(insert(t, 'B_KEY', true, new Date().toISOString()))).toBe('23514');
    await insert(t, 'C_KEY', false, new Date().toISOString());
  });
  it('a row cannot point at another project\'s environment (composite key)', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    const bad = db.admin.query('INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, sdk_instance) VALUES ($1, $2, $3, true, now(), $4)', [a.projectId, b.environmentId, 'A_KEY', INSTANCE]);
    expect(await code(bad)).toBe('23503');
  });
  it('the incident kind is accepted by incidents and alert rules (CHECKs widened)', async () => {
    const t = await createTestTenant(api);
    await db.admin.query(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, first_seen_at, last_seen_at, last_evidence, occurrence_count)
       VALUES ($1, $2, 'env_var_missing', 'A_KEY', 'high', 'evidence', 'high', now(), now(), '{}', 1)`, [t.projectId, t.environmentId]);
    await db.admin.query("INSERT INTO alert_rules (environment_id, project_id, kind, enabled, updated_at) VALUES ($1, $2, 'env_var_missing', true, now())", [t.environmentId, t.projectId]);
  });
});

describe('roles', () => {
  it('ingest ctx (api) writes and reads only its own project\'s rows; cannot delete; cannot rewrite name or project', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await insert(b, 'B_ONLY');
    const add = (t: Tenant, name: string) => withIngestTx(api, t, (tx) => clientOf(tx).query(
      'INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, sdk_instance) VALUES ($1, $2, $3, true, now(), $4)', [t.projectId, t.environmentId, name, INSTANCE]));
    await add(a, 'A_KEY');
    const seen = await withIngestTx(api, a, (tx) => clientOf(tx).query('SELECT name FROM config_reports'));
    expect(seen.rows).toEqual([{ name: 'A_KEY' }]);
    // a row for another project is refused by row-level security
    expect(await code(withIngestTx(api, a, (tx) => clientOf(tx).query(
      'INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, sdk_instance) VALUES ($1, $2, $3, true, now(), $4)', [b.projectId, b.environmentId, 'X_KEY', INSTANCE])))).toBe('42501');
    expect(await code(withIngestTx(api, a, (tx) => clientOf(tx).query('DELETE FROM config_reports')))).toBe('42501');
    expect(await code(withIngestTx(api, a, (tx) => clientOf(tx).query("UPDATE config_reports SET name = 'Z_KEY'")))).toBe('42501');
    expect(await code(withIngestTx(api, a, (tx) => clientOf(tx).query('UPDATE config_reports SET project_id = $1', [b.projectId])))).toBe('42501');
    // updating the other project's row changes nothing (RLS hides it)
    const r = await withIngestTx(api, a, (tx) => clientOf(tx).query('UPDATE config_reports SET present = false, missing_since = now() WHERE name = $1', ['B_ONLY']));
    expect(r.rowCount).toBe(0);
  });

  it('worker_core reads its own project\'s rows and nothing more (no insert, update, delete)', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await insert(a, 'A_KEY');
    await insert(b, 'B_KEY');
    expect((await withWorkerTx(worker, a.projectId, (tx) => clientOf(tx).query('SELECT name FROM config_reports'))).rows).toEqual([{ name: 'A_KEY' }]);
    for (const sql of ['UPDATE config_reports SET present = true', 'DELETE FROM config_reports',
      `INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, sdk_instance) SELECT project_id, environment_id, 'N_KEY', true, now(), sdk_instance FROM config_reports`]) {
      expect(await code(withWorkerTx(worker, a.projectId, (tx) => clientOf(tx).query(sql))), sql).toBe('42501');
    }
  });

  it('the dashboard user reads their own names only, and writes nothing', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await insert(a, 'A_KEY');
    await insert(b, 'B_ONLY');
    expect((await withUserTx(api, a.userId, (tx) => clientOf(tx).query('SELECT name FROM config_reports'))).rows).toEqual([{ name: 'A_KEY' }]);
    expect((await withUserTx(api, a.userId, (tx) => listConfigReports(tx, { projectId: b.projectId, env: 'test' })).catch((e: unknown) => (e as { code: string }).code))).toBe('not_found');
    expect(await code(withUserTx(api, a.userId, (tx) => clientOf(tx).query('DELETE FROM config_reports')))).toBe('42501');
    const changed = await withUserTx(api, a.userId, (tx) => clientOf(tx).query('UPDATE config_reports SET present = false, missing_since = now()'));
    expect(changed.rowCount).toBe(0);
  });

  it('deleting the environment removes its rows (cascade)', async () => {
    const a = await createTestTenant(api);
    await insert(a, 'A_KEY');
    await db.admin.query('DELETE FROM projects WHERE id = $1', [a.projectId]);
    expect((await db.admin.query('SELECT 1 FROM config_reports WHERE project_id = $1', [a.projectId])).rows).toEqual([]);
  });
});
