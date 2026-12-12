import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, type IngestRecord } from '@signal/shared';
import { processDelivery } from '../src/process';
import { detectCtx, incidents, ingest, rec, uuid, type Env, type Tenant } from './helpers';

// P2.7: Resend reports an email event (event id = the svix-id header); the app must record the status. Same rule engine as P2.4,
// own incident kind `email_status_not_applied`. A provider bounce is NOT an incident: it is information about the recipient.
let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
}, 120_000);
afterAll(async () => {
  await env.db.drop();
});

const tenant = (): Promise<Tenant> => createTestTenant(env.api, 'test');
type Step = { name: string; ok: boolean; ms: number; code?: string };
const ok = (name: string): Step => ({ name, ok: true, ms: 1 });
const bad = (name: string, code: string): Step => ({ name, ok: false, ms: 1, code });

/** One verified Resend delivery of event `svixId` (no livemode in Resend payloads), ingested and detected. */
async function run(t: Tenant, svixId: string, o: { type?: string; outcome?: 'processed' | 'failed'; steps?: Step[] } = {}): Promise<string> {
  const d = uuid();
  const P = 'resend';
  const records: IngestRecord[] = [
    rec.start(d, {}, P),
    rec.verified(d, svixId, { event_type: o.type ?? 'email.delivered', livemode: null, object_type: 'email', object_id: 'e0a1b2c3-0000-4000-8000-000000000001' }, P),
    rec.finish(d, o.outcome ?? 'processed', { signature: 'valid', ...(o.steps === undefined ? {} : { steps: o.steps }) }, P),
  ];
  await ingest(env, t, records);
  await processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId: d, ctx: detectCtx() });
  return d;
}
const all = async (t: Tenant) => incidents(env, t);
const mine = async (t: Tenant) => (await all(t)).filter((i) => i.kind === 'email_status_not_applied');
const evidenceOf = async (id: string | undefined): Promise<Record<string, unknown>> =>
  (await env.q<{ last_evidence: Record<string, unknown> }>('SELECT last_evidence FROM incidents WHERE id = $1', [id]))[0]?.last_evidence ?? {};
const alerts = async (t: Tenant): Promise<string[]> => (await env.q<{ transition: string }>(
  `SELECT j.payload->>'transition' AS transition FROM jobs j JOIN incidents i ON i.id = (j.payload->>'incident_id')::uuid
   WHERE j.project_id = $1 AND j.queue = 'alert' AND i.kind = 'email_status_not_applied'`, [t.projectId])).map((x) => x.transition).sort();
const rules = (t: Tenant) => env.q<{ provider: string; event_type: string; steps: string[]; enabled: boolean; source: string }>(
  'SELECT provider, event_type, steps, enabled, source FROM expected_step_rules WHERE environment_id = $1 ORDER BY event_type', [t.environmentId]);

describe('Resend email status rule', () => {
  it('the starter step name switches the rule on per event type; a later event without it opens email_status_not_applied (never payment_not_applied)', async () => {
    const t = await tenant();
    await run(t, 'msg_1', { steps: [ok('email_status_update')] });
    expect(await rules(t)).toEqual([{ provider: 'resend', event_type: 'email.delivered', steps: ['email_status_update'], enabled: true, source: 'auto' }]);
    expect(await all(t)).toEqual([]);

    await run(t, 'msg_2', { steps: [ok('log_only')] });
    const open = await mine(t);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: 'email_status_not_applied', subject_key: 'resend:email.delivered', status: 'open', severity: 'high', basis: 'evidence', occurrence_count: 1 });
    expect((await all(t)).filter((i) => i.kind === 'payment_not_applied')).toEqual([]);
    const last = await evidenceOf(open[0]?.id);
    expect(last).toMatchObject({ provider: 'resend', event_type: 'email.delivered', required_steps: 'email_status_update', missing_steps: 'email_status_update', reported_steps: 'log_only' });
    expect(await alerts(t)).toEqual(['opened']);
    expect(fixGuide({ kind: 'email_status_not_applied', evidence: last as never }).code).toBe('PROC_STEP_MISSING');
  });

  it('a provider bounce the app recorded is no incident; a bounce the app did not record is one (subject = the event type)', async () => {
    const t = await tenant();
    await run(t, 'msg_b1', { type: 'email.bounced', steps: [ok('email_status_update')] });
    expect(await all(t)).toEqual([]);
    await run(t, 'msg_b2', { type: 'email.bounced', steps: [] });
    expect((await mine(t)).map((i) => i.subject_key)).toEqual(['resend:email.bounced']);
  });

  it('a failed email_status_update (swallowed database error) gets the database guidance', async () => {
    const t = await tenant();
    await run(t, 'msg_1', { steps: [bad('email_status_update', 'db_error:42501')] });
    const [inc] = await mine(t);
    expect(inc).toMatchObject({ status: 'open' });
    expect(fixGuide({ kind: 'email_status_not_applied', evidence: (await evidenceOf(inc?.id)) as never }).code).toBe('PROC_DB_ERROR');
  });

  it('provider redelivery of the same event (same svix-id) that now succeeds resolves the incident, one recovery alert', async () => {
    const t = await tenant();
    await run(t, 'msg_ok', { steps: [ok('email_status_update')] }); // rule on
    await run(t, 'msg_x', { steps: [] });
    expect((await mine(t))[0]).toMatchObject({ status: 'open' });
    await run(t, 'msg_x', { steps: [ok('email_status_update')] });
    expect((await mine(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect(await alerts(t)).toEqual(['opened', 'resolved']);
  });

  it('events with no starter (complained, delivery_delayed, sent) add no rule and never alarm', async () => {
    const t = await tenant();
    for (const [i, type] of ['email.complained', 'email.delivery_delayed', 'email.sent'].entries()) await run(t, `msg_${i}`, { type, steps: [] });
    expect(await rules(t)).toEqual([]);
    expect(await all(t)).toEqual([]);
  });

  it('the database stores the kind (CHECK widened on incidents and alert_rules)', async () => {
    const t = await tenant();
    await run(t, 'msg_1', { steps: [ok('email_status_update')] });
    await run(t, 'msg_2', { steps: [] });
    expect((await mine(t)).length).toBe(1);
    await env.q(`INSERT INTO alert_rules (project_id, environment_id, kind, enabled) VALUES ($1, $2, 'email_status_not_applied', false)`, [t.projectId, t.environmentId]);
  });
});
