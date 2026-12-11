import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { isAlertableKind } from '@signal/shared';
import { autoResolve, resolveIncident, withUserTx, withWorkerTx } from '@signal/db';
import { at, ingest, NOW, rec, uuid, type Env } from './helpers';
import { processDelivery } from '../src/process';
import { detectCtx } from './helpers';
import { addIncident, addRecipient, decisions, enqueueAlert, outbox, planAll, SETTINGS } from './alert-helpers';

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});
const live = () => createTestTenant(env.api, 'live');
// live key → payload livemode must be true (else env_mismatch is also reported)
const liveRun = (d: string, e: string, outcome: 'processed' | 'failed') => [rec.start(d), rec.verified(d, e, { livemode: true }), rec.finish(d, outcome, { signature: 'valid' })];
const opened = (t: Awaited<ReturnType<typeof live>>, id: string) => enqueueAlert(env, t, { transition: 'opened', incident_id: id }, `incident:${id}:opened`);
const resolved = (t: Awaited<ReturnType<typeof live>>, id: string) => enqueueAlert(env, t, { transition: 'resolved', incident_id: id }, `incident:${id}:resolved`);

describe('planner: who gets mailed', () => {
  it('live failed incident → one outbox row per VERIFIED recipient; pending / muted / removed / suppressed get nothing', async () => {
    const t = await live();
    const ok = await addRecipient(env, t, { status: 'verified' });
    await addRecipient(env, t, { status: 'pending' });
    await addRecipient(env, t, { status: 'muted' });
    const sup = await addRecipient(env, t, { status: 'verified' });
    await env.q("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'bounce')", [sup.email]);
    const inc = await addIncident(env, t);
    await opened(t, inc);
    await planAll(env);
    const rows = await outbox(env, t);
    expect(rows.map((r) => [r.kind, r.recipient_id, r.status])).toEqual([['opened', ok.id, 'pending']]);
    expect(await decisions(env, t)).toMatchObject([{ incident_id: inc, transition: 'opened', decision: 'planned', recipients: 1 }]);
    expect(await env.q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'mail'", [t.projectId])).toHaveLength(1);
  });

  it('defaults: test env OFF, live slow OFF, live failed ON; per-env override flips them', async () => {
    const t = await createTestTenant(env.api, 'test');
    await addRecipient(env, t);
    const a = await addIncident(env, t, { kind: 'failed' });
    await opened(t, a);
    await planAll(env);
    expect(await decisions(env, t)).toMatchObject([{ decision: 'rule_off' }]);
    expect(await outbox(env, t)).toHaveLength(0);

    await env.q("INSERT INTO alert_rules (environment_id, project_id, kind, enabled) VALUES ($1, $2, 'failed', true)", [t.environmentId, t.projectId]);
    const b = await addIncident(env, t, { kind: 'failed', subject: 'stripe:other' });
    await opened(t, b);
    await planAll(env);
    expect((await decisions(env, t)).find((d) => d.incident_id === b)?.decision).toBe('planned');

    const l = await live();
    await addRecipient(env, l);
    const slow = await addIncident(env, l, { kind: 'slow' });
    await opened(l, slow);
    await planAll(env);
    expect(await decisions(env, l)).toMatchObject([{ decision: 'rule_off' }]);
    await env.q("INSERT INTO alert_rules (environment_id, project_id, kind, enabled) VALUES ($1, $2, 'failed', false)", [l.environmentId, l.projectId]);
    const f = await addIncident(env, l, { kind: 'failed' });
    await opened(l, f);
    await planAll(env);
    expect((await decisions(env, l)).find((d) => d.incident_id === f)?.decision).toBe('rule_off');
  });

  it('no verified recipient → decision no_recipients (visible, nothing queued)', async () => {
    const t = await live();
    await addRecipient(env, t, { status: 'pending' });
    const inc = await addIncident(env, t);
    await opened(t, inc);
    await planAll(env);
    expect(await decisions(env, t)).toMatchObject([{ decision: 'no_recipients', recipients: 0 }]);
    expect(await outbox(env, t)).toHaveLength(0);
  });

  it('internal_error (and any non-vocabulary kind) is never alertable (I11)', () => {
    expect(isAlertableKind('internal_error')).toBe(false);
    expect(isAlertableKind('blocked_target')).toBe(false);
    expect(isAlertableKind('failed')).toBe(true);
  });
});

describe('planner: exactly-once + order-free + bounded', () => {
  it('replay / duplicate jobs for the same transition never mail twice', async () => {
    const t = await live();
    await addRecipient(env, t);
    const inc = await addIncident(env, t);
    await opened(t, inc);
    await planAll(env);
    await enqueueAlert(env, t, { transition: 'opened', incident_id: inc }, 'dup-1');
    await enqueueAlert(env, t, { transition: 'opened', incident_id: inc }, 'dup-2');
    const r = await planAll(env);
    expect(r.every((x) => x.type === 'incident' && x.replay)).toBe(true);
    expect(await outbox(env, t)).toHaveLength(1);
  });

  it('recovery exactly once under 20 concurrent resolved jobs; recovery follows the open alert', async () => {
    const t = await live();
    await addRecipient(env, t);
    const inc = await addIncident(env, t);
    await opened(t, inc);
    await planAll(env);
    await env.q("UPDATE incidents SET status = 'resolved', resolved_at = $2, resolved_by = 'auto' WHERE id = $1", [inc, NOW.toISOString()]);
    for (let i = 0; i < 20; i++) await enqueueAlert(env, t, { transition: 'resolved', incident_id: inc }, `r-${i}`);
    await planAll(env);
    expect((await outbox(env, t)).map((r) => r.kind).sort()).toEqual(['opened', 'resolved']);
    expect((await decisions(env, t)).filter((d) => d.transition === 'resolved')).toHaveLength(1);
  });

  it('manual resolve vs auto-resolve race → one recovery job → one recovery mail', async () => {
    const t = await live();
    await addRecipient(env, t);
    const d1 = uuid();
    await ingest(env, t, liveRun(d1, 'evt_r', 'failed'));
    await processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId: d1, ctx: detectCtx() });
    const d2 = uuid();
    await ingest(env, t, liveRun(d2, 'evt_r', 'processed'));
    const openId = (await env.q<{ id: string }>('SELECT id FROM incidents WHERE environment_id = $1', [t.environmentId]))[0]?.id ?? '';
    await Promise.all([
      processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId: d2, ctx: detectCtx() }),
      withUserTx(env.api, t.userId, (tx) => resolveIncident(tx, openId, NOW)),
    ]);
    await planAll(env);
    expect(await env.q('SELECT kind, status, resolved_by FROM incidents WHERE environment_id = $1', [t.environmentId])).toHaveLength(1);
    expect((await outbox(env, t)).map((r) => r.kind).sort()).toEqual(['opened', 'resolved']);
  });

  it('resolved processed BEFORE opened → same end state (open decided inline, later opened job is a replay)', async () => {
    const t = await live();
    await addRecipient(env, t);
    const inc = await addIncident(env, t, { status: 'resolved' });
    await resolved(t, inc);
    await planAll(env);
    expect((await outbox(env, t)).map((r) => r.kind).sort()).toEqual(['opened', 'resolved']);
    await opened(t, inc);
    await planAll(env);
    expect(await outbox(env, t)).toHaveLength(2);
  });

  it('no recovery mail when the open alert was suppressed (rule off)', async () => {
    const t = await createTestTenant(env.api, 'test'); // test env: default OFF
    await addRecipient(env, t);
    const inc = await addIncident(env, t, { status: 'resolved' });
    await opened(t, inc);
    await resolved(t, inc);
    await planAll(env);
    expect(await decisions(env, t)).toMatchObject([{ transition: 'opened', decision: 'rule_off' }, { transition: 'resolved', decision: 'no_open_alert' }]);
    expect(await outbox(env, t)).toHaveLength(0);
  });

  it('recovery uses the open decision, not today\'s rules: rule switched off after the alert → still told it recovered', async () => {
    const t = await live();
    await addRecipient(env, t);
    const inc = await addIncident(env, t);
    await opened(t, inc);
    await planAll(env);
    await env.q("INSERT INTO alert_rules (environment_id, project_id, kind, enabled) VALUES ($1, $2, 'failed', false)", [t.environmentId, t.projectId]);
    await env.q("UPDATE incidents SET status = 'resolved', resolved_at = now(), resolved_by = 'user' WHERE id = $1", [inc]);
    await resolved(t, inc);
    await planAll(env);
    expect((await outbox(env, t)).map((r) => r.kind).sort()).toEqual(['opened', 'resolved']);
  });

  it('cooldown under concurrency: 10 incidents of one (kind, subject) opened at once → exactly 1 mail; after the window → mailed again', async () => {
    const t = await live();
    await addRecipient(env, t);
    for (let i = 0; i < 10; i++) {
      const id = await addIncident(env, t, { subject: 'stripe:invoice.paid', status: 'resolved' });
      await opened(t, id);
    }
    await planAll(env);
    const ds = await decisions(env, t);
    expect(ds.filter((d) => d.decision === 'planned')).toHaveLength(1);
    expect(ds.filter((d) => d.decision === 'cooldown')).toHaveLength(9);
    expect(await outbox(env, t)).toHaveLength(1);

    const later = at(SETTINGS.cooldownMs + 1000);
    const again = await addIncident(env, t, { subject: 'stripe:invoice.paid', status: 'resolved' });
    await opened(t, again);
    await planAll(env, later);
    expect((await decisions(env, t)).find((d) => d.incident_id === again)?.decision).toBe('planned');
    // a different subject is independent of that cooldown
    const other = await addIncident(env, t, { subject: 'stripe:customer.created' });
    await opened(t, other);
    await planAll(env, at(1));
    expect((await decisions(env, t)).find((d) => d.incident_id === other)?.decision).toBe('planned');
  });

  it('a suppressed alert does not burn the cooldown (no recipients now, recipient later)', async () => {
    const t = await live();
    const a = await addIncident(env, t, { subject: 'x:y', status: 'resolved' });
    await opened(t, a);
    await planAll(env);
    await addRecipient(env, t);
    const b = await addIncident(env, t, { subject: 'x:y' });
    await opened(t, b);
    await planAll(env, at(1000));
    expect((await decisions(env, t)).find((d) => d.incident_id === b)?.decision).toBe('planned');
  });

  it('100 concurrent distinct failures → mail bounded by the project daily cap; the rest are recorded as capped', async () => {
    const t = await live();
    await addRecipient(env, t);
    const settings = { ...SETTINGS, projectDailyCap: 10 };
    for (let i = 0; i < 100; i++) await opened(t, await addIncident(env, t, { subject: `stripe:type_${i}` }));
    await planAll(env, NOW, settings);
    expect(await outbox(env, t)).toHaveLength(10);
    const ds = await decisions(env, t);
    expect(ds.filter((d) => d.decision === 'planned')).toHaveLength(10);
    expect(ds.filter((d) => d.decision === 'capped')).toHaveLength(90);
    // 24 h later the window has moved: new alerts flow again
    const later = await addIncident(env, t, { subject: 'stripe:later' });
    await opened(t, later);
    await planAll(env, at(25 * 3_600_000), settings);
    expect((await decisions(env, t)).find((d) => d.incident_id === later)?.decision).toBe('planned');
  });

  it('autoResolve through the real detect path enqueues recovery that plans a mail', async () => {
    const t = await live();
    await addRecipient(env, t);
    const inc = await addIncident(env, t, { kind: 'incomplete' });
    await opened(t, inc);
    await planAll(env);
    const d = uuid();
    await ingest(env, t, [rec.start(d), rec.finish(d, 'processed')]);
    await withWorkerTx(env.worker, t.projectId, (tx) => autoResolve(tx, t.environmentId, { provider: 'stripe', eventId: null, deliveryId: d }, NOW));
    expect(await outbox(env, t)).toHaveLength(1);
  });
});

describe('planner: verification + test alert + tenant isolation', () => {
  it('verify: ONE mail to the pending address only; never to other recipients; expired / suppressed / already-verified → nothing', async () => {
    const t = await live();
    const other = await addRecipient(env, t, { status: 'verified' });
    const pend = await addRecipient(env, t, { status: 'pending' });
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: pend.id }, 'v1');
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: other.id }, 'v2'); // verified: nothing
    const expired = await addRecipient(env, t, { status: 'pending', expiresInMs: -1000 });
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: expired.id }, 'v3');
    const sup = await addRecipient(env, t, { status: 'pending' });
    await env.q("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'complaint')", [sup.email]);
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: sup.id }, 'v4');
    await planAll(env);
    expect((await outbox(env, t)).map((r) => [r.kind, r.recipient_id])).toEqual([['verify', pend.id]]);
    // duplicate verify job for the same nonce → same dedupe key → still one row
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: pend.id }, 'v5');
    await planAll(env);
    expect(await outbox(env, t)).toHaveLength(1);
  });

  it('test alert: one mail per verified recipient, bypasses rules; capped by the daily cap', async () => {
    const t = await createTestTenant(env.api, 'test'); // alerts default OFF here: test alert still goes
    const a = await addRecipient(env, t);
    await addRecipient(env, t, { status: 'pending' });
    await enqueueAlert(env, t, { transition: 'test', environment_id: t.environmentId });
    await planAll(env);
    expect((await outbox(env, t)).map((r) => [r.kind, r.recipient_id])).toEqual([['test', a.id]]);
    await enqueueAlert(env, t, { transition: 'test', environment_id: t.environmentId });
    const r = await planAll(env, NOW, { ...SETTINGS, projectDailyCap: 1 });
    expect(r).toMatchObject([{ type: 'test', queued: 0, capped: true }]);
  });

  it('a job can only plan inside its OWN project: foreign incident / recipient / environment ids are "gone"/ignored', async () => {
    const a = await live();
    const b = await live();
    await addRecipient(env, a);
    await addRecipient(env, b);
    const foreign = await addIncident(env, b);
    await enqueueAlert(env, a, { transition: 'opened', incident_id: foreign });
    const r = await planAll(env);
    expect(r).toEqual([{ type: 'gone' }]);
    expect(await outbox(env, a)).toHaveLength(0);
    expect(await outbox(env, b)).toHaveLength(0);
  });

  it('malformed job payload → permanent error (job dead-letters), never a partial plan', async () => {
    const t = await live();
    await enqueueAlert(env, t, { transition: 'bogus' });
    await expect(planAll(env)).rejects.toThrow(/bad transition/);
    await enqueueAlert(env, t, { transition: 'opened', incident_id: 'not-a-uuid' });
    await expect(planAll(env)).rejects.toThrow(/bad incident_id/);
  });
});
