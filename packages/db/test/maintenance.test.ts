import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertProjectAccess, beat, coreStats, createProject, deleteAccount, deleteProject, dueAccountDeletions, ensureUser, markAuthDeleted,
  monitorStats, purgeDeletedProjects, readHeartbeats, runRetention, sweepStaleOutbox, withUserTx, type Pool,
} from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';
import { scopedTx } from '../src/tx';

// P1.10: retention window, batches (resumable, concurrent), purge, account deletion, heartbeats.

let db: TestDatabase;
let api: Pool;
let core: Pool;
let mon: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  core = db.poolAs('worker_core');
  mon = db.poolAs('worker_monitor');
});
afterAll(async () => {
  await db.drop();
});
beforeEach(async () => {
  await db.admin.query('TRUNCATE jobs, email_outbox, alert_recipients, incident_links, incidents, delivery_calls, events, deliveries, daily_usage, worker_heartbeats CASCADE');
});

const NOW = new Date('2026-06-01T12:00:00.000Z');
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * 86_400_000).toISOString();
type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const tenant = (): Promise<Tenant> => createTestTenant(api);
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
const count = async (table: string, projectId: string): Promise<number> =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE project_id = $1`, [projectId]))[0]?.n);

async function delivery(t: Tenant, ageDays: number, eventId: string | null = null): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, event_id, signature, first_received_at, last_received_at)
           VALUES ($1, $2, $3, 'stripe', $4, 'valid', $5, $5)`, [t.projectId, t.environmentId, id, eventId, daysAgo(ageDays)]);
  await q(`INSERT INTO delivery_calls (project_id, environment_id, delivery_id, seq, method, host, ms, timeout_set, outcome, canon)
           VALUES ($1, $2, $3, 0, 'GET', 'x.test', 1, true, 'ok', 'c')`, [t.projectId, t.environmentId, id]);
  if (eventId !== null) {
    await q(`INSERT INTO events (project_id, environment_id, provider, event_id, created_at) VALUES ($1, $2, 'stripe', $3, $4)
             ON CONFLICT DO NOTHING`, [t.projectId, t.environmentId, eventId, daysAgo(ageDays)]);
  }
  return id;
}
async function incident(t: Tenant, status: 'open' | 'resolved', ageDays: number): Promise<string> {
  const rows = await q<{ id: string }>(
    `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, status, first_seen_at, last_seen_at, resolved_at, resolved_by)
     VALUES ($1, $2, 'failed', $3, 'high', 'evidence', 'high', $4, $5, $5, $6, $7) RETURNING id`,
    [t.projectId, t.environmentId, randomUUID(), status, daysAgo(ageDays), status === 'resolved' ? daysAgo(ageDays) : null, status === 'resolved' ? 'user' : null]);
  return rows[0]?.id ?? '';
}
const bounds = { batch: 100, maxBatches: 10, pauseMs: 0 };
const retain = (o: Partial<Parameters<typeof runRetention>[1]> = {}) => runRetention(core, { ...bounds, now: NOW, days: 30, incidentDays: 90, ...o });

describe('retention', () => {
  it('window respected: older rows go (calls cascade), newer stay; an old event with a recent delivery stays', async () => {
    const t = await tenant();
    await delivery(t, 31, 'evt_old');
    const kept = await delivery(t, 29, 'evt_new');
    await delivery(t, 31, 'evt_redelivered');
    await delivery(t, 1, 'evt_redelivered');
    const r = await retain();
    expect(r.more).toEqual([]);
    expect(r.deleted).toMatchObject({ deliveries: 2, events: 1 });
    expect(await count('deliveries', t.projectId)).toBe(2);
    expect(await count('delivery_calls', t.projectId)).toBe(2);
    expect((await q<{ event_id: string }>('SELECT event_id FROM events ORDER BY event_id')).map((e) => e.event_id)).toEqual(['evt_new', 'evt_redelivered']);
    expect(await q('SELECT 1 FROM deliveries WHERE delivery_id = $1', [kept])).toHaveLength(1);
  });

  it('incidents have their own window; an open incident is never removed', async () => {
    const t = await tenant();
    const gone = await incident(t, 'resolved', 91);
    const recent = await incident(t, 'resolved', 60);
    const open = await incident(t, 'open', 400);
    await retain();
    const left = (await q<{ id: string }>('SELECT id FROM incidents WHERE project_id = $1', [t.projectId])).map((x) => x.id).sort();
    expect(left).toEqual([recent, open].sort());
    expect(left).not.toContain(gone);
  });

  it('finished and dead jobs expire; pending ones never do', async () => {
    const t = await tenant();
    await q(`INSERT INTO jobs (project_id, queue, payload, dedupe_key, status, run_after, created_at, completed_at, dead_at) VALUES
      ($1, 'detect', '{}', 'a', 'done', $2, $2, $2, NULL), ($1, 'detect', '{}', 'b', 'dead', $2, $2, NULL, $2), ($1, 'detect', '{}', 'c', 'pending', $2, $2, NULL, NULL)`,
    [t.projectId, daysAgo(40)]);
    await retain();
    expect((await q<{ dedupe_key: string }>('SELECT dedupe_key FROM jobs')).map((j) => j.dedupe_key)).toEqual(['c']);
  });

  it('batch cap → reports more; the next run resumes where it stopped (same effect as being killed)', async () => {
    const t = await tenant();
    for (let i = 0; i < 5; i++) await delivery(t, 40);
    const first = await retain({ batch: 2, maxBatches: 1 });
    expect(first.deleted.deliveries).toBe(2);
    expect(first.more).toContain('deliveries');
    expect(await count('deliveries', t.projectId)).toBe(3);
    await retain({ batch: 2, maxBatches: 10 });
    expect(await count('deliveries', t.projectId)).toBe(0);
    expect((await retain()).deleted).toEqual({});
  });

  it('two runs at once while new data arrives: no error, nothing recent lost', async () => {
    const t = await tenant();
    for (let i = 0; i < 40; i++) await delivery(t, 40);
    const writes = Array.from({ length: 20 }, () => delivery(t, 0));
    await Promise.all([retain({ batch: 5 }), retain({ batch: 5 }), ...writes]);
    expect(await count('deliveries', t.projectId)).toBe(20);
  });

  it('delete rights only in the maintenance role, which worker_core must switch into and api cannot', async () => {
    const t = await tenant();
    await delivery(t, 40);
    await expect(scopedTx(core, { 'app.project_id': t.projectId }, (c) => c.query('DELETE FROM deliveries'))).rejects.toMatchObject({ code: '42501' });
    expect(await count('deliveries', t.projectId)).toBe(1);
    const may = await q<{ role: string; set: boolean; inherit: boolean }>(
      `SELECT r AS role, pg_has_role(r, 'worker_retention', 'SET') AS set, pg_has_role(r, 'worker_retention', 'USAGE') AS inherit
       FROM unnest(ARRAY['api', 'worker_core', 'worker_monitor']) r ORDER BY r`);
    expect(may).toEqual([
      { role: 'api', set: false, inherit: false }, { role: 'worker_core', set: true, inherit: false }, { role: 'worker_monitor', set: false, inherit: false },
    ]);
  });
});

describe('purge of deleted projects', () => {
  it('removes the project and its data, leaves other projects and the audit log', async () => {
    const a = await tenant();
    const b = await tenant();
    for (const t of [a, b]) {
      await delivery(t, 1, `evt_${t.projectId}`);
      await incident(t, 'open', 1);
    }
    await withUserTx(api, a.userId, (tx) => deleteProject(tx, a.projectId));
    expect(await purgeDeletedProjects(core, { ...bounds, limit: 10 })).toMatchObject({ purged: 1, pending: 0 });
    expect(await q('SELECT 1 FROM projects WHERE id = $1', [a.projectId])).toHaveLength(0);
    for (const table of ['environments', 'deliveries', 'delivery_calls', 'events', 'incidents']) expect([table, await count(table, a.projectId)]).toEqual([table, 0]);
    expect(await count('deliveries', b.projectId)).toBe(1);
    expect((await q('SELECT 1 FROM audit_log WHERE project_id = $1', [a.projectId])).length).toBeGreaterThan(0);
  });

  it('batch cap: the project stays until its data is gone', async () => {
    const t = await tenant();
    for (let i = 0; i < 5; i++) await delivery(t, 1);
    await withUserTx(api, t.userId, (tx) => deleteProject(tx, t.projectId));
    expect(await purgeDeletedProjects(core, { batch: 2, maxBatches: 1, pauseMs: 0, limit: 10 })).toMatchObject({ purged: 0, pending: 1 });
    expect(await count('deliveries', t.projectId)).toBe(3);
    expect(await purgeDeletedProjects(core, { ...bounds, limit: 10 })).toMatchObject({ purged: 1 });
  });
});

describe('account deletion', () => {
  it('tombstone: email gone, projects deleted, keys revoked, not re-created by a later request, no new projects', async () => {
    const t = await tenant();
    await withUserTx(api, t.userId, (tx) => deleteAccount(tx));
    await withUserTx(api, t.userId, (tx) => deleteAccount(tx)); // retry is harmless
    expect((await q('SELECT email, deleted_at IS NOT NULL AS deleted FROM users WHERE id = $1', [t.userId]))[0]).toEqual({ email: null, deleted: true });
    expect(await q('SELECT 1 FROM api_keys WHERE project_id = $1 AND revoked_at IS NULL', [t.projectId])).toHaveLength(0);
    await expect(withUserTx(api, t.userId, (tx) => assertProjectAccess(tx, t.projectId))).rejects.toMatchObject({ code: 'not_found' });
    expect(await ensureUser(api, { userId: t.userId, email: 'back@example.com' })).toMatchObject({ deleted: true, email: null });
    await expect(withUserTx(api, t.userId, (tx) => createProject(tx, { name: 'again', workflow: 'custom', maxProjects: 10 }))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await q("SELECT 1 FROM audit_log WHERE actor_user_id = $1 AND action = 'account.delete'", [t.userId])).toHaveLength(1);
  });

  it('worker sees only deleted accounts, once, until the sign-in record is marked removed', async () => {
    const gone = await tenant();
    await tenant();
    await withUserTx(api, gone.userId, (tx) => deleteAccount(tx));
    const due = await dueAccountDeletions(core, { now: NOW, limit: 100 });
    expect(due.map((d) => d.userId)).toContain(gone.userId);
    expect((await core.query('SELECT id FROM users')).rowCount).toBe(due.length);
    await markAuthDeleted(core, gone.userId, NOW);
    expect((await dueAccountDeletions(core, { now: NOW, limit: 100 })).map((d) => d.userId)).not.toContain(gone.userId);
  });
});

describe('stale mail outbox', () => {
  async function mail(t: Tenant, ageMs: number): Promise<string> {
    const r = await q<{ id: string }>(`INSERT INTO alert_recipients (project_id, email, verify_nonce, verify_expires_at, verify_window_start, created_by) VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`,
      [t.projectId, `${randomUUID().slice(0, 8)}@example.com`, 'a'.repeat(64), NOW.toISOString(), t.userId]);
    const when = new Date(NOW.getTime() - ageMs).toISOString();
    const o = await q<{ id: string }>(`INSERT INTO email_outbox (project_id, recipient_id, kind, dedupe_key, snapshot, created_at, updated_at)
      VALUES ($1, $2, 'test', $3, '{}', $4, $4) RETURNING id`, [t.projectId, r[0]?.id, randomUUID(), when]);
    return o[0]?.id ?? '';
  }
  const job = (t: Tenant, outboxId: string, status: 'pending' | 'dead') => q(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, status, run_after, created_at, dead_at)
     VALUES ($1, 'mail', jsonb_build_object('outbox_id', $2::text), 'outbox:' || $2::text, $3, $4, $4, $5)`,
    [t.projectId, outboxId, status, NOW.toISOString(), status === 'dead' ? NOW.toISOString() : null]);

  it('dead job → mail marked failed (visible); lost job → queued again; waiting or recent mail untouched', async () => {
    const t = await tenant();
    const dead = await mail(t, 7_200_000);
    const lost = await mail(t, 7_200_000);
    const waiting = await mail(t, 7_200_000);
    const recent = await mail(t, 1000);
    await job(t, dead, 'dead');
    await job(t, waiting, 'pending');
    expect(await sweepStaleOutbox(core, { now: NOW, olderThanMs: 3_600_000, limit: 50 })).toEqual({ failed: 1, requeued: 1 });
    const status = new Map((await q<{ id: string; status: string }>('SELECT id, status FROM email_outbox')).map((o) => [o.id, o.status]));
    expect([status.get(dead), status.get(lost), status.get(waiting), status.get(recent)]).toEqual(['failed', 'pending', 'pending', 'pending']);
    expect(await q("SELECT 1 FROM jobs WHERE queue = 'mail' AND status = 'pending' AND dedupe_key = 'outbox:' || $1::text", [lost])).toHaveLength(1);
    expect(await sweepStaleOutbox(core, { now: NOW, olderThanMs: 3_600_000, limit: 50 })).toEqual({ failed: 0, requeued: 0 });
    expect((await coreStats(core, { queues: ['mail'], now: NOW })).mailFailed24h).toBe(1);
  });
});

describe('heartbeats', () => {
  it('each worker writes only its own row; the api reads both', async () => {
    const stats = await coreStats(core, { queues: ['detect'], now: NOW });
    expect(stats).toMatchObject({ pending: 0, dead: 0, oldestDueAt: null });
    await beat(core, 'core', stats, NOW);
    await beat(mon, 'monitor', await monitorStats(mon, NOW), NOW);
    expect((await readHeartbeats(api)).map((h) => h.kind).sort()).toEqual(['core', 'monitor']);
    await expect(beat(mon, 'core', stats, NOW)).rejects.toThrow(/row-level security|permission/i);
    await expect(beat(api, 'core', stats, NOW)).rejects.toThrow(/permission/i);
  });

  it('lag counts only due jobs of the queues this worker consumes', async () => {
    const t = await tenant();
    await q(`INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at) VALUES
      ($1, 'detect', '{}', 'due', $2, $2), ($1, 'mail', '{}', 'unconsumed', $3, $3), ($1, 'detect', '{}', 'later', $4, $4)`,
    [t.projectId, daysAgo(1), daysAgo(5), daysAgo(-1)]);
    expect((await coreStats(core, { queues: ['detect'], now: NOW })).oldestDueAt).toBe(daysAgo(1));
  });
});
