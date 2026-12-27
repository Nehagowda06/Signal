import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addRecipient, applySuppression, claimCooldown, completeVerification, enqueueTestAlert, getVerifyState, listMailableRecipientIds, listRecipients, loadInviterEmail,
  listRuleOverrides, muteRecipient, queueMail, recordAlertDecision, removeRecipient, resendVerification, setRuleOverride, withRecipientTx, withUserTx, withWorkerTx,
  type Pool,
} from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let api: Pool;
let worker: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  worker = db.poolAs('worker_core');
});
afterAll(async () => {
  await db.drop();
});

const T0 = new Date('2026-12-10T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const DAY = 86_400_000;
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const tenant = (): Promise<Tenant> => createTestTenant(api, 'live');
const mail = (): string => `r-${randomUUID().slice(0, 8)}@example.com`;
const add = (t: Tenant, email = mail(), o: { max?: number; perDay?: number; now?: Date } = {}) =>
  withUserTx(api, t.userId, (tx) => addRecipient(tx, { projectId: t.projectId, email, maxRecipients: o.max ?? 5, ttlMs: 3_600_000, maxVerifyPerDay: o.perDay ?? 3, now: o.now ?? T0 }));
const verifyJobs = (t: Tenant) => q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert' AND payload->>'transition' = 'verify'", [t.projectId]);
async function verified(t: Tenant): Promise<{ id: string; email: string }> {
  const r = await add(t);
  await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [r.recipient.id]);
  return { id: r.recipient.id, email: r.recipient.email };
}

describe('recipients (dashboard ctx)', () => {
  it('add → pending + exactly one verify job + audit; same address again = same row', async () => {
    const t = await tenant();
    const r = await add(t, 'Owner+Test@Example.com'.toLowerCase());
    expect(r).toMatchObject({ created: true, recipient: { status: 'pending', suppressed: false, verifiedAt: null } });
    expect(await verifyJobs(t)).toHaveLength(1); // dedupe: one pending verify job per recipient
    expect(await q("SELECT action FROM audit_log WHERE project_id = $1 AND action = 'recipient.add'", [t.projectId])).toHaveLength(1);
    const again = await add(t, r.recipient.email);
    expect(again).toMatchObject({ created: false, recipient: { id: r.recipient.id } });
    expect(await verifyJobs(t)).toHaveLength(1);
    expect(await withUserTx(api, t.userId, (tx) => listRecipients(tx, t.projectId))).toHaveLength(1);
  });

  it('worker reads the inviter of a pending recipient in its own project, and no other user email', async () => {
    const [a, b] = [await tenant(), await tenant()];
    await q("UPDATE users SET email = 'a-owner@example.test' WHERE id = $1", [a.userId]);
    await q("UPDATE users SET email = 'b-owner@example.test' WHERE id = $1", [b.userId]);
    const ra = (await add(a)).recipient.id;
    const rb = (await add(b)).recipient.id;
    const as = <T>(t: Tenant, fn: (tx: Parameters<Parameters<typeof withWorkerTx>[2]>[0]) => Promise<T>) => withWorkerTx(worker, t.projectId, fn);
    expect(await as(a, (tx) => loadInviterEmail(tx, ra))).toBe('a-owner@example.test');
    expect(await as(a, (tx) => loadInviterEmail(tx, rb))).toBeNull(); // other tenant's recipient
    const visible = async (t: Tenant) => (await as(t, (tx) => clientOf(tx).query<{ email: string }>('SELECT email FROM users WHERE deleted_at IS NULL'))).rows.map((r) => r.email);
    expect(await visible(a)).toEqual(['a-owner@example.test']); // RLS, not just the WHERE clause
    expect((await worker.query('SELECT email FROM users')).rowCount).toBe(0); // no tenant ctx
    await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [ra]);
    expect(await visible(a)).toEqual([]); // confirmed: no longer readable
  });

  it('cap per project holds under concurrency (advisory lock + count)', async () => {
    const t = await tenant();
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => add(t, mail(), { max: 3 })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of res) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'limit_reached' });
    expect(await q('SELECT 1 FROM alert_recipients WHERE project_id = $1', [t.projectId])).toHaveLength(3);
  });

  it('verification mails per recipient per day are limited atomically (we are not a spam relay)', async () => {
    const t = await tenant();
    const r = await add(t);
    const id = r.recipient.id;
    const resend = (now: Date) => withUserTx(api, t.userId, (tx) => resendVerification(tx, { projectId: t.projectId, recipientId: id, ttlMs: 3_600_000, maxVerifyPerDay: 3, now }));
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => resend(T0)));
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(2); // 1 at add + 2 = 3/day
    const rej = res.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(rej.reason).toMatchObject({ code: 'rate_limited' });
    expect((rej.reason as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(80_000);
    await expect(add(t, r.recipient.email, { now: at(1000) })).rejects.toMatchObject({ code: 'rate_limited' }); // re-adding is the same limit
    await resend(at(DAY + 1000)); // new window
  });

  it('resend rotates the nonce (old link dies) and extends the TTL', async () => {
    const t = await tenant();
    const r = await add(t);
    const before = (await q<{ verify_nonce: string }>('SELECT verify_nonce FROM alert_recipients WHERE id = $1', [r.recipient.id]))[0]?.verify_nonce;
    await withUserTx(api, t.userId, (tx) => resendVerification(tx, { projectId: t.projectId, recipientId: r.recipient.id, ttlMs: 7_200_000, maxVerifyPerDay: 3, now: at(1000) }));
    const after = (await q<{ verify_nonce: string; verify_expires_at: Date }>('SELECT verify_nonce, verify_expires_at FROM alert_recipients WHERE id = $1', [r.recipient.id]))[0];
    expect(after?.verify_nonce).not.toBe(before);
    expect(after?.verify_expires_at.getTime()).toBe(at(1000 + 7_200_000).getTime());
  });

  it('resend on a non-pending recipient → invalid_request; remove → gone (+ audit); unknown → not_found', async () => {
    const t = await tenant();
    const v = await verified(t);
    await expect(withUserTx(api, t.userId, (tx) => resendVerification(tx, { projectId: t.projectId, recipientId: v.id, ttlMs: 1, maxVerifyPerDay: 3, now: T0 }))).rejects.toMatchObject({ code: 'invalid_request' });
    await withUserTx(api, t.userId, (tx) => removeRecipient(tx, { projectId: t.projectId, recipientId: v.id }));
    await expect(withUserTx(api, t.userId, (tx) => removeRecipient(tx, { projectId: t.projectId, recipientId: v.id }))).rejects.toMatchObject({ code: 'not_found' });
    expect(await q("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'recipient.remove'", [t.projectId])).toHaveLength(1);
  });

  it('tenant isolation: another user sees nothing, cannot resend/remove/add into the project, RLS holds below the repo', async () => {
    const a = await tenant();
    const b = await tenant();
    const r = await add(a);
    expect(await withUserTx(api, b.userId, (tx) => listRecipients(tx, a.projectId))).toEqual([]);
    await expect(withUserTx(api, b.userId, (tx) => resendVerification(tx, { projectId: a.projectId, recipientId: r.recipient.id, ttlMs: 1, maxVerifyPerDay: 3, now: T0 }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(withUserTx(api, b.userId, (tx) => removeRecipient(tx, { projectId: a.projectId, recipientId: r.recipient.id }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(withUserTx(api, b.userId, (tx) => addRecipient(tx, { projectId: a.projectId, email: mail(), maxRecipients: 5, ttlMs: 1, maxVerifyPerDay: 3, now: T0 }))).rejects.toThrow();
    // raw SQL, repo bypassed: still nothing visible / writable
    await withUserTx(api, b.userId, async (tx) => {
      const c = clientOf(tx);
      expect((await c.query('SELECT 1 FROM alert_recipients WHERE project_id = $1', [a.projectId])).rowCount).toBe(0);
      expect((await c.query('DELETE FROM alert_recipients WHERE id = $1', [r.recipient.id])).rowCount).toBe(0);
    });
    expect(await q('SELECT 1 FROM alert_recipients WHERE project_id = $1', [a.projectId])).toHaveLength(1);
  });

  it('an owner can never mark an address verified/muted/unmuted by himself (trigger) nor change its email (column grants)', async () => {
    const t = await tenant();
    const r = await add(t);
    await withUserTx(api, t.userId, async (tx) => {
      const c = clientOf(tx);
      await c.query('SAVEPOINT s');
      await expect(c.query("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [r.recipient.id])).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO s');
      await expect(c.query("UPDATE alert_recipients SET email = 'x@example.com' WHERE id = $1", [r.recipient.id])).rejects.toMatchObject({ code: '42501' });
    });
    expect((await q<{ status: string }>('SELECT status FROM alert_recipients WHERE id = $1', [r.recipient.id]))[0]?.status).toBe('pending');
  });

  it('DB rejects malformed addresses even if the app were bypassed', async () => {
    const t = await tenant();
    for (const bad of ['a@b.c\r\nBcc: x@y.z', 'a b@c.de', 'a,b@c.de', '<a@c.de>', 'UPPER@example.com', 'nope', '@x.com']) {
      await expect(q(
        `INSERT INTO alert_recipients (project_id, email, verify_nonce, verify_expires_at, verify_window_start, created_by)
         VALUES ($1, $2, repeat('a', 64), now(), now(), $3)`, [t.projectId, bad, t.userId])).rejects.toMatchObject({ code: '23514' });
    }
  });
});

describe('token links (recipient ctx)', () => {
  const nonceOf = async (id: string): Promise<string> => (await q<{ verify_nonce: string }>('SELECT verify_nonce FROM alert_recipients WHERE id = $1', [id]))[0]?.verify_nonce ?? '';

  it('verify: pending → verified once; second use, wrong nonce and expiry all fail', async () => {
    const t = await tenant();
    const r = (await add(t)).recipient;
    const nonce = await nonceOf(r.id);
    const st = await withRecipientTx(api, r.id, (tx) => getVerifyState(tx));
    expect(st).toMatchObject({ status: 'pending', nonce });
    expect(await withRecipientTx(api, r.id, (tx) => completeVerification(tx, 'f'.repeat(64), at(1000)))).toBe(false);
    expect(await withRecipientTx(api, r.id, (tx) => completeVerification(tx, nonce, at(3_600_001)))).toBe(false); // ttl 1 h
    // two clicks at once → exactly one wins
    const res = await Promise.all([1, 2, 3, 4, 5].map(() => withRecipientTx(api, r.id, (tx) => completeVerification(tx, nonce, at(1000)))));
    expect(res.filter(Boolean)).toHaveLength(1);
    expect(await nonceOf(r.id)).not.toBe(nonce); // nonce burned
    expect(await withRecipientTx(api, r.id, (tx) => completeVerification(tx, nonce, at(2000)))).toBe(false);
    expect((await q<{ status: string; verified_at: Date }>('SELECT status, verified_at FROM alert_recipients WHERE id = $1', [r.id]))[0]).toMatchObject({ status: 'verified' });
  });

  it('mute: verified → muted (idempotent); pending stays pending', async () => {
    const t = await tenant();
    const v = await verified(t);
    expect(await withRecipientTx(api, v.id, (tx) => muteRecipient(tx, at(1)))).toBe(true);
    expect(await withRecipientTx(api, v.id, (tx) => muteRecipient(tx, at(2)))).toBe(true);
    expect((await q<{ status: string; muted_at: Date }>('SELECT status, muted_at FROM alert_recipients WHERE id = $1', [v.id]))[0]).toMatchObject({ status: 'muted', muted_at: at(1) });
    const p = (await add(t)).recipient;
    expect(await withRecipientTx(api, p.id, (tx) => muteRecipient(tx, at(1)))).toBe(false);
    expect((await q<{ status: string }>('SELECT status FROM alert_recipients WHERE id = $1', [p.id]))[0]?.status).toBe('pending');
  });

  it('the ctx exposes exactly ONE row: other recipients (even same project) are invisible and untouchable', async () => {
    const t = await tenant();
    const a = (await add(t)).recipient;
    const b = (await add(t)).recipient;
    await withRecipientTx(api, a.id, async (tx) => {
      const c = clientOf(tx);
      expect((await c.query('SELECT id FROM alert_recipients')).rows).toEqual([{ id: a.id }]);
      expect((await c.query("UPDATE alert_recipients SET verify_expires_at = now() WHERE id = $1", [b.id])).rowCount).toBe(0);
      expect((await c.query('DELETE FROM alert_recipients WHERE id = $1', [a.id])).rowCount).toBe(0); // no delete via token
      expect((await c.query('SELECT 1 FROM projects')).rowCount).toBe(0);
    });
    expect(await withRecipientTx(api, randomUUID(), (tx) => getVerifyState(tx))).toBeNull();
  });
});

describe('rules + test alert', () => {
  it('override upsert is idempotent, per environment, audited; defaults come from code (no row)', async () => {
    const t = await tenant();
    expect(await withUserTx(api, t.userId, (tx) => listRuleOverrides(tx, t.projectId, 'live'))).toEqual({});
    const set = (enabled: boolean, env: 'live' | 'test' = 'live') => withUserTx(api, t.userId, (tx) => setRuleOverride(tx, { projectId: t.projectId, env, kind: 'slow', enabled, now: T0 }));
    await set(true);
    await set(true);
    await set(false);
    await set(true, 'test');
    expect(await withUserTx(api, t.userId, (tx) => listRuleOverrides(tx, t.projectId, 'live'))).toEqual({ slow: false });
    expect(await withUserTx(api, t.userId, (tx) => listRuleOverrides(tx, t.projectId, 'test'))).toEqual({ slow: true });
    expect(await q("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'setting.alert_rule'", [t.projectId])).toHaveLength(4);
    const other = await tenant();
    await expect(withUserTx(api, other.userId, (tx) => setRuleOverride(tx, { projectId: t.projectId, env: 'live', kind: 'failed', enabled: false, now: T0 }))).rejects.toThrow();
    expect(await q("SELECT 1 FROM alert_rules WHERE kind = 'failed' AND project_id = $1", [t.projectId])).toHaveLength(0);
  });

  it('test alert needs a verified recipient; one pending job per environment', async () => {
    const t = await tenant();
    const enq = () => withUserTx(api, t.userId, (tx) => enqueueTestAlert(tx, { projectId: t.projectId, env: 'live', now: T0 }));
    await expect(enq()).rejects.toMatchObject({ code: 'invalid_request' });
    await add(t); // pending is not enough
    await expect(enq()).rejects.toMatchObject({ code: 'invalid_request' });
    await verified(t);
    await enq();
    await enq();
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND payload->>'transition' = 'test'", [t.projectId])).toHaveLength(1);
  });
});

describe('worker side (project ctx)', () => {
  it('sees only its own project: recipients, no cross-project outbox writes, no recipient/rule writes at all', async () => {
    const a = await tenant();
    const b = await tenant();
    const ra = await verified(a);
    await verified(b);
    expect(await withWorkerTx(worker, a.projectId, (tx) => listMailableRecipientIds(tx))).toEqual([ra.id]);
    await withWorkerTx(worker, a.projectId, async (tx) => {
      const c = clientOf(tx);
      await c.query('SAVEPOINT s');
      await expect(c.query(
        `INSERT INTO email_outbox (project_id, recipient_id, kind, dedupe_key, snapshot, created_at, updated_at) SELECT project_id, id, 'test', 'x-' || id, '{}', now(), now() FROM alert_recipients WHERE project_id = $1`,
        [b.projectId])).resolves.toMatchObject({ rowCount: 0 }); // SELECT filtered by RLS: nothing to copy
      await c.query('ROLLBACK TO s');
      await expect(c.query(`INSERT INTO email_outbox (project_id, recipient_id, kind, dedupe_key, snapshot, created_at, updated_at) VALUES ($1, $2, 'test', 'forged', '{}', now(), now())`, [b.projectId, ra.id])).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO s');
      await expect(c.query("UPDATE alert_recipients SET status = 'verified'")).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO s');
      await expect(c.query('DELETE FROM alert_recipients')).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('api role cannot read decisions / cooldowns / suppression list, only listed outbox columns of own projects, nor write suppressions beyond INSERT', async () => {
    const t = await tenant();
    await withUserTx(api, t.userId, async (tx) => {
      const c = clientOf(tx);
      for (const tbl of ['incident_alerts', 'alert_cooldowns', 'email_suppressions', 'inbound_webhook_events']) {
        await c.query('SAVEPOINT s');
        await expect(c.query(`SELECT 1 FROM ${tbl}`)).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO s');
      }
      // Outbox: column grant for the undelivered list (migration alert_delivery_read), never the whole row.
      for (const q of ['SELECT * FROM email_outbox', 'SELECT dedupe_key FROM email_outbox']) {
        await c.query('SAVEPOINT s');
        await expect(c.query(q)).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO s');
      }
      await expect(c.query("DELETE FROM email_suppressions WHERE email = 'a@b.co'")).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('outbox rows are invisible to a user who does not own the project (RLS alone, no WHERE)', async () => {
    const t = await tenant();
    await add(t);
    await db.admin.query(
      `INSERT INTO email_outbox (project_id, recipient_id, kind, dedupe_key, snapshot, created_at, updated_at)
       SELECT $1, id, 'test', gen_random_uuid()::text, '{}', now(), now() FROM alert_recipients WHERE project_id = $1 LIMIT 1`,
      [t.projectId],
    );
    const seenBy = (userId: string): Promise<number> =>
      withUserTx(api, userId, async (tx) => (await clientOf(tx).query('SELECT id FROM email_outbox WHERE project_id = $1', [t.projectId])).rows.length);
    expect(await seenBy(t.userId)).toBe(1);
    expect(await seenBy(randomUUID())).toBe(0);
  });

  it('cooldown claim: 20 concurrent callers → exactly one winner; window expiry re-opens it; other subjects independent', async () => {
    const t = await tenant();
    const claim = (subject: string, now: Date) => withWorkerTx(worker, t.projectId, (tx) => claimCooldown(tx, { environmentId: t.environmentId, kind: 'failed', subjectKey: subject, cooldownMs: 60_000, now }));
    const res = await Promise.all(Array.from({ length: 20 }, () => claim('s1', T0)));
    expect(res.filter(Boolean)).toHaveLength(1);
    expect(await claim('s1', at(59_999))).toBe(false);
    expect(await claim('s1', at(60_000))).toBe(true);
    expect(await claim('s2', at(1))).toBe(true);
  });

  it('queueMail dedupes (20 concurrent → 1 row + 1 job); decision recorded once', async () => {
    const t = await tenant();
    const v = await verified(t);
    const inc = (await q<{ id: string }>(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, first_seen_at, last_seen_at)
       VALUES ($1, $2, 'failed', 's', 'high', 'evidence', 'high', now(), now()) RETURNING id`, [t.projectId, t.environmentId]))[0]?.id ?? '';
    const queue = () => withWorkerTx(worker, t.projectId, (tx) => queueMail(tx, { recipientId: v.id, incidentId: inc, kind: 'opened', dedupeKey: `k:${inc}`, snapshot: { a: 1 }, now: T0 }));
    expect((await Promise.all(Array.from({ length: 20 }, queue))).filter(Boolean)).toHaveLength(1);
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'mail'", [t.projectId])).toHaveLength(1);
    const decide = () => withWorkerTx(worker, t.projectId, (tx) => recordAlertDecision(tx, { incidentId: inc, environmentId: t.environmentId, transition: 'opened', decision: 'planned', recipients: 1, now: T0 }));
    expect((await Promise.all(Array.from({ length: 20 }, decide))).filter(Boolean)).toHaveLength(1);
  });

  it('outbox snapshot is size-capped by the DB', async () => {
    const t = await tenant();
    const v = await verified(t);
    await expect(withWorkerTx(worker, t.projectId, (tx) => queueMail(tx, { recipientId: v.id, incidentId: null, kind: 'test', dedupeKey: 'big', snapshot: { x: 'a'.repeat(9000) }, now: T0 }))).rejects.toMatchObject({ code: '23514' });
  });
});

describe('suppression list (bounces / complaints)', () => {
  it('applied once, replay is a no-op, case-insensitive, shown as suppressed, never mailable', async () => {
    const t = await tenant();
    const v = await verified(t);
    const ev = `msg_${randomUUID()}`;
    const apply = (eventId = ev, emails: string[] = [v.email.toUpperCase()]) => applySuppression(api, { provider: 'resend', eventId, emails, reason: 'bounce', now: T0 });
    expect(await apply()).toBe('applied');
    expect(await apply()).toBe('replayed');
    expect(await q('SELECT 1 FROM email_suppressions WHERE email = $1', [v.email])).toHaveLength(1);
    expect((await withUserTx(api, t.userId, (tx) => listRecipients(tx, t.projectId)))[0]).toMatchObject({ suppressed: true, status: 'verified' });
    expect(await withWorkerTx(worker, t.projectId, (tx) => listMailableRecipientIds(tx))).toEqual([]);
    expect(await apply(`msg_${randomUUID()}`)).toBe('applied'); // new event, same address: still one row
    expect(await q('SELECT 1 FROM email_suppressions WHERE email = $1', [v.email])).toHaveLength(1);
  });

  it('concurrent deliveries of one event: exactly one applies', async () => {
    const ev = `msg_${randomUUID()}`;
    const res = await Promise.all(Array.from({ length: 10 }, () => applySuppression(api, { provider: 'resend', eventId: ev, emails: [mail()], reason: 'complaint', now: T0 })));
    expect(res.filter((r) => r === 'applied')).toHaveLength(1);
  });
});
