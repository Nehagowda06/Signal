import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, type Pool } from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

// P2.7 migration 1765361800000_email_status_kind: two CHECKs widened by one value; down removes only that kind's rows.
let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
}, 120_000);
afterAll(async () => {
  await db.drop();
});

const sql = readFileSync(`${MIGRATIONS_DIR}/1765361800000_email_status_kind.sql`, 'utf8');
const [up = '', down = ''] = sql.replace('-- Up Migration', '').split('-- Down Migration');

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
}
const incident = (projectId: string, environmentId: string, kind: string) => db.admin.query(
  `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, status, first_seen_at, last_seen_at, last_evidence)
   VALUES ($1, $2, $3, $4, 'high', 'evidence', 'high', 'open', now(), now(), '{}'::jsonb)`, [projectId, environmentId, kind, `resend:${randomUUID().slice(0, 8)}`]);
const rule = (projectId: string, environmentId: string, kind: string) => db.admin.query(
  'INSERT INTO alert_rules (project_id, environment_id, kind, enabled) VALUES ($1, $2, $3, true)', [projectId, environmentId, kind]);

describe('migration 1765361800000_email_status_kind', () => {
  it('accepts the new kind on incidents and alert_rules, still refuses an unknown one', async () => {
    const t = await createTestTenant(api);
    expect(await code(incident(t.projectId, t.environmentId, 'email_status_not_applied'))).toBe('no error');
    expect(await code(rule(t.projectId, t.environmentId, 'email_status_not_applied'))).toBe('no error');
    expect(await code(incident(t.projectId, t.environmentId, 'not_a_kind'))).toBe('23514');
    expect(await code(rule(t.projectId, t.environmentId, 'not_a_kind'))).toBe('23514');
  });

  it('down removes only email_status_not_applied rows (other kinds and tenants stay); up again accepts the kind', async () => {
    const t = await createTestTenant(api);
    await incident(t.projectId, t.environmentId, 'payment_not_applied');
    await incident(t.projectId, t.environmentId, 'email_status_not_applied');
    await rule(t.projectId, t.environmentId, 'env_var_missing');
    try {
      await db.admin.query(down);
      expect((await db.admin.query<{ kind: string }>('SELECT kind FROM incidents WHERE project_id = $1', [t.projectId])).rows).toEqual([{ kind: 'payment_not_applied' }]);
      expect((await db.admin.query('SELECT 1 FROM alert_rules WHERE project_id = $1 AND kind = $2', [t.projectId, 'env_var_missing'])).rowCount).toBe(1);
      expect(await code(incident(t.projectId, t.environmentId, 'email_status_not_applied'))).toBe('23514');
    } finally {
      await db.admin.query(up);
    }
    expect(await code(incident(t.projectId, t.environmentId, 'email_status_not_applied'))).toBe('no error');
  });
});
