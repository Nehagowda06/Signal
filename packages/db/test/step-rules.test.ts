import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermanentError } from '@signal/shared';
import { deleteStepRule, listStepRules, putStepRule, withUserTx, withWorkerTx, type Pool } from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

// P2.4 expected-step rules: dashboard repo (ownership, quota, audit), database constraints, and what each role may do.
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
const NOW = new Date('2026-12-12T10:00:00.000Z');
const put = (t: Tenant, o: { eventType?: string; steps?: string[]; anyOf?: string[]; enabled?: boolean; max?: number; provider?: string; projectId?: string } = {}) =>
  withUserTx(api, t.userId, (tx) => putStepRule(tx, {
    projectId: o.projectId ?? t.projectId, env: 'test', provider: o.provider ?? 'stripe', eventType: o.eventType ?? 'invoice.paid', steps: o.steps ?? ['apply_payment'],
    anyOf: o.anyOf ?? [], enabled: o.enabled ?? true, maxRules: o.max ?? 50, now: NOW, requestId: 'req-1',
  }));
const reason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof PermanentError ? e.code : (e as { code?: string }).code ?? String(e);
  }
};
const admin = (sql: string, p: unknown[] = []) => db.admin.query(sql, p);

describe('dashboard repo', () => {
  it('put creates a user-owned rule, replaces it in place (same id), and lists it', async () => {
    const t = await createTestTenant(api);
    const a = await put(t, { steps: ['apply_payment'] });
    expect(a).toMatchObject({ env: 'test', provider: 'stripe', eventType: 'invoice.paid', steps: ['apply_payment'], anyOf: [], enabled: true, source: 'user' });
    const b = await put(t, { steps: ['record_invoice'], anyOf: ['grant_access', 'no_action'], enabled: false });
    expect(b).toMatchObject({ id: a.id, steps: ['record_invoice'], anyOf: ['grant_access', 'no_action'], enabled: false, source: 'user' });
    expect(b.updatedAt.getTime()).toBe(NOW.getTime());
    expect(await withUserTx(api, t.userId, (tx) => listStepRules(tx, t.projectId, 'test'))).toHaveLength(1);
    expect(await withUserTx(api, t.userId, (tx) => listStepRules(tx, t.projectId, 'live'))).toEqual([]);
  });

  it('a put over a worker-made (auto) rule makes it a user rule', async () => {
    const t = await createTestTenant(api);
    await admin(`INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, source) VALUES ($1, $2, 'stripe', 'invoice.paid', '{apply_payment}', 'auto')`, [t.projectId, t.environmentId]);
    expect(await put(t, { enabled: false })).toMatchObject({ source: 'user', enabled: false });
  });

  it('quota: the limit stops a new rule, never a replace; 8 parallel puts against a limit of 3 leave exactly 3', async () => {
    const t = await createTestTenant(api);
    await put(t, { eventType: 'a.one', max: 2 });
    await put(t, { eventType: 'a.two', max: 2 });
    expect(await reason(put(t, { eventType: 'a.three', max: 2 }))).toBe('limit_reached');
    await expect(put(t, { eventType: 'a.two', steps: ['changed'], max: 2 })).resolves.toMatchObject({ steps: ['changed'] });
    const u = await createTestTenant(api);
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => put(u, { eventType: `p.${i}`, max: 3 })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect((await admin('SELECT count(*)::int AS n FROM expected_step_rules WHERE environment_id = $1', [u.environmentId])).rows[0]).toEqual({ n: 3 });
  });

  it('tenant isolation: another user can neither read, replace nor delete a rule (404, never 403)', async () => {
    const owner = await createTestTenant(api);
    const other = await createTestTenant(api);
    const rule = await put(owner);
    expect(await withUserTx(api, other.userId, (tx) => listStepRules(tx, owner.projectId, 'test'))).toEqual([]);
    expect(await reason(put(other, { projectId: owner.projectId }))).toBe('not_found');
    expect(await reason(withUserTx(api, other.userId, (tx) => deleteStepRule(tx, { projectId: owner.projectId, id: rule.id })))).toBe('not_found');
    // own user, other project's id in the path: also not found
    expect(await reason(withUserTx(api, owner.userId, (tx) => deleteStepRule(tx, { projectId: other.projectId, id: rule.id })))).toBe('not_found');
    expect(await withUserTx(api, owner.userId, (tx) => listStepRules(tx, owner.projectId, 'test'))).toHaveLength(1);
    await withUserTx(api, owner.userId, (tx) => deleteStepRule(tx, { projectId: owner.projectId, id: rule.id }));
    expect(await withUserTx(api, owner.userId, (tx) => listStepRules(tx, owner.projectId, 'test'))).toEqual([]);
  });

  it('every put and delete is audited with the actor, the project and the rule id', async () => {
    const t = await createTestTenant(api);
    const r = await put(t);
    await withUserTx(api, t.userId, (tx) => deleteStepRule(tx, { projectId: t.projectId, id: r.id, requestId: 'req-2' }));
    const rows = (await admin("SELECT action, project_id, target_id, request_id FROM audit_log WHERE actor_user_id = $1 AND action LIKE 'step_rule.%' ORDER BY action", [t.userId])).rows;
    expect(rows).toEqual([
      { action: 'step_rule.delete', project_id: t.projectId, target_id: r.id, request_id: 'req-2' },
      { action: 'step_rule.put', project_id: t.projectId, target_id: r.id, request_id: 'req-1' },
    ]);
  });
});

describe('database constraints (a bad row cannot exist, whatever the caller)', () => {
  const insert = (t: Tenant, o: { provider?: string; type?: string; steps?: string[]; anyOf?: string[]; source?: string }): Promise<unknown> =>
    admin(
      `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, any_of, source) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [t.projectId, t.environmentId, o.provider ?? 'stripe', o.type ?? 'invoice.paid', o.steps ?? ['s'], o.anyOf ?? [], o.source ?? 'user'],
    );
  it.each([
    ['nothing required', { steps: [] }],
    ['an empty name', { steps: ['a', ''] }],
    ['upper case / space / semicolon in a name', { steps: ['Apply Payment;'] }],
    ['11 steps', { steps: Array.from({ length: 11 }, (_, i) => `s${i}`) }],
    ['a name over the length bound (any_of)', { steps: [], anyOf: ['x'.repeat(700)] }],
    ['unknown provider', { provider: 'paypal' }],
    ['wildcard in the middle', { type: 'a.*.b' }],
    ['bare wildcard', { type: '*' }],
    ['LIKE characters in an event type', { type: 'a%b' }],
    ['unknown source', { source: 'root' }],
  ])('refuses: %s', async (_name, o) => {
    const t = await createTestTenant(api);
    await expect(insert(t, o)).rejects.toMatchObject({ code: '23514' });
  });

  it('accepts exact types and a trailing family; one rule per (environment, provider, event type)', async () => {
    const t = await createTestTenant(api);
    await insert(t, { type: 'customer.subscription.*' });
    await insert(t, { type: 'customer.subscription.updated' });
    await expect(insert(t, { type: 'customer.subscription.updated' })).rejects.toMatchObject({ code: '23505' });
    await insert(t, { provider: 'custom:acme', type: 'customer.subscription.updated' });
  });
});

describe('roles', () => {
  it('worker_core may read the rules of its project and add one, never change or delete one; another project is invisible', async () => {
    const t = await createTestTenant(api);
    const other = await createTestTenant(api);
    await put(other);
    const add = (steps: string[]) => withWorkerTx(worker, t.projectId, (tx) => clientOf(tx).query(
      `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, source) VALUES ($1, $2, 'stripe', 'charge.refunded', $3, 'auto')`,
      [t.projectId, t.environmentId, steps]));
    await add(['apply_refund']);
    const seen = await withWorkerTx(worker, t.projectId, (tx) => clientOf(tx).query('SELECT event_type FROM expected_step_rules'));
    expect(seen.rows).toEqual([{ event_type: 'charge.refunded' }]); // not the other project's rule
    const denied = (sql: string) => reason(withWorkerTx(worker, t.projectId, (tx) => clientOf(tx).query(sql)));
    expect(await denied("UPDATE expected_step_rules SET enabled = false")).toBe('42501');
    expect(await denied('DELETE FROM expected_step_rules')).toBe('42501');
    // a row for another project is refused by row-level security
    expect(await reason(withWorkerTx(worker, t.projectId, (tx) => clientOf(tx).query(
      `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, source) VALUES ($1, $2, 'stripe', 'x.y', '{s}', 'auto')`,
      [other.projectId, other.environmentId])))).toBe('42501');
  });

  it('api (dashboard) cannot choose id or timestamps of a new rule', async () => {
    const t = await createTestTenant(api);
    const denied = await reason(withUserTx(api, t.userId, (tx) => clientOf(tx).query(
      `INSERT INTO expected_step_rules (id, project_id, environment_id, provider, event_type, steps, source) VALUES (gen_random_uuid(), $1, $2, 'stripe', 'x.y', '{s}', 'user')`,
      [t.projectId, t.environmentId])));
    expect(denied).toBe('42501');
  });
});
