import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadStepRule, eventSatisfiesRule, withWorkerTx } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, stepRuleMatches, type IngestRecord } from '@signal/shared';
import { processDelivery } from '../src/process';
import { detectCtx, incidents, ingest, rec, uuid, type Env, type Tenant } from './helpers';

// P2.4 expected-step rules, end to end: real ingest → real detect job → incident → auto-resolve. Rules are OFF until a user (or a
// starter step name) switches them on: an unannotated handler never alarms.
let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
}, 120_000);
afterAll(async () => {
  await env.db.drop();
});

const tenant = (): Promise<Tenant> => createTestTenant(env.api, 'test');
const detect = (t: Tenant, deliveryId: string) =>
  processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId, ctx: detectCtx() });
type Step = { name: string; ok: boolean; ms: number; code?: string; rows?: number };
const ok = (name: string): Step => ({ name, ok: true, ms: 1 });
const bad = (name: string, code?: string): Step => ({ name, ok: false, ms: 1, ...(code === undefined ? {} : { code }) });

/** One delivery of event `e`, ingested and detected. */
async function run(
  t: Tenant, e: string, o: { outcome?: 'processed' | 'failed' | 'skipped_duplicate'; steps?: Step[]; type?: string; verified?: boolean; synthetic?: boolean } = {},
): Promise<string> {
  const d = uuid();
  const records: IngestRecord[] = [rec.start(d, o.synthetic === true ? { synthetic: true } : {})];
  if (o.verified !== false) records.push(rec.verified(d, e, { event_type: o.type ?? 'checkout.session.completed' }));
  records.push(rec.finish(d, o.outcome ?? 'processed', { ...(o.verified === false ? {} : { signature: 'valid' as const }), ...(o.steps === undefined ? {} : { steps: o.steps }) }));
  await ingest(env, t, records);
  await detect(t, d);
  return d;
}
const rules = (t: Tenant) => env.q<{ event_type: string; steps: string[]; any_of: string[]; enabled: boolean; source: string }>(
  'SELECT event_type, steps, any_of, enabled, source FROM expected_step_rules WHERE environment_id = $1 ORDER BY event_type', [t.environmentId]);
const live = async (t: Tenant) => (await incidents(env, t)).filter((i) => i.kind === 'payment_not_applied');
/** Alert transitions queued for payment_not_applied incidents only (other detectors raise their own alerts). */
const alerts = async (t: Tenant): Promise<string[]> => (await env.q<{ transition: string }>(
  `SELECT j.payload->>'transition' AS transition FROM jobs j JOIN incidents i ON i.id = (j.payload->>'incident_id')::uuid
   WHERE j.project_id = $1 AND j.queue = 'alert' AND i.kind = 'payment_not_applied'`, [t.projectId])).map((x) => x.transition).sort();
const evidenceOf = async (id: string | undefined): Promise<Record<string, unknown>> =>
  (await env.q<{ last_evidence: Record<string, unknown> }>('SELECT last_evidence FROM incidents WHERE id = $1', [id]))[0]?.last_evidence ?? {};
const addRule = (t: Tenant, r: { type: string; steps?: string[]; anyOf?: string[]; enabled?: boolean; provider?: string }): Promise<unknown> =>
  env.q(
    `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, any_of, enabled, source) VALUES ($1, $2, $3, $4, $5, $6, $7, 'user')`,
    [t.projectId, t.environmentId, r.provider ?? 'stripe', r.type, r.steps ?? [], r.anyOf ?? [], r.enabled ?? true],
  );

describe('rule switch-on', () => {
  it('an unannotated handler (no steps) never alarms and adds no rule', async () => {
    const t = await tenant();
    await run(t, 'evt_1');
    await run(t, 'evt_2', { steps: [ok('something_else')] });
    expect(await live(t)).toEqual([]);
    expect(await rules(t)).toEqual([]);
  });

  it('a starter step name switches the rule on (auto, enabled); the next event without it opens payment_not_applied with the step list as evidence', async () => {
    const t = await tenant();
    await run(t, 'evt_1', { steps: [ok('apply_payment')] });
    expect(await rules(t)).toEqual([{ event_type: 'checkout.session.completed', steps: ['apply_payment'], any_of: [], enabled: true, source: 'auto' }]);
    expect(await live(t)).toEqual([]);

    await run(t, 'evt_2', { steps: [ok('log_event')] });
    const [inc] = await live(t);
    expect(inc).toMatchObject({ kind: 'payment_not_applied', subject_key: 'stripe:checkout.session.completed', status: 'open', severity: 'high', basis: 'evidence', occurrence_count: 1 });
    const last_evidence = await evidenceOf(inc?.id);
    expect(last_evidence).toMatchObject({ provider: 'stripe', event_type: 'checkout.session.completed', required_steps: 'apply_payment', missing_steps: 'apply_payment', reported_steps: 'log_event' });
    expect(await alerts(t)).toEqual(['opened']);
    const g = fixGuide({ kind: 'payment_not_applied', evidence: last_evidence as never });
    expect(g.code).toBe('PROC_STEP_MISSING');
    expect(g.evidence.map((x) => x.key)).toEqual(['provider', 'event_type', 'required_steps', 'missing_steps', 'reported_steps']);
  });

  it('the starter name reported as FAILED (a swallowed database error) switches the rule on AND opens the incident at once, with the database guidance', async () => {
    const t = await tenant();
    await run(t, 'evt_1', { steps: [bad('apply_payment', 'db_error:42501')] });
    const [inc] = await live(t);
    expect(inc).toMatchObject({ status: 'open' });
    const last_evidence = await evidenceOf(inc?.id);
    expect(last_evidence).toMatchObject({ failed_step: 'apply_payment', step_code: 'db_error:42501', reported_steps: 'apply_payment (failed)' });
    expect(fixGuide({ kind: 'payment_not_applied', evidence: last_evidence as never }).code).toBe('PROC_DB_ERROR');
  });

  it('only a verified, processed, non-synthetic delivery counts: unverified, failed, duplicate and synthetic ones never create or break a rule', async () => {
    const t = await tenant();
    await run(t, 'evt_u', { verified: false, steps: [ok('apply_payment')] });
    await run(t, 'evt_f', { outcome: 'failed', steps: [ok('apply_payment')] });
    await run(t, 'evt_d', { outcome: 'skipped_duplicate', steps: [ok('apply_payment')] });
    await run(t, 'evt_s', { synthetic: true, steps: [ok('apply_payment')] });
    expect(await rules(t)).toEqual([]);
    await addRule(t, { type: 'checkout.session.completed', steps: ['apply_payment'] });
    await run(t, 'evt_u2', { verified: false });
    await run(t, 'evt_f2', { outcome: 'failed' });
    await run(t, 'evt_d2', { outcome: 'skipped_duplicate' });
    await run(t, 'evt_s2', { synthetic: true });
    expect(await live(t)).toEqual([]);
  });

  it('a disabled rule stays off (and is not re-added); a user rule is never replaced by the worker; other event types and other tenants are untouched', async () => {
    const t = await tenant();
    const other = await tenant();
    await addRule(t, { type: 'checkout.session.completed', steps: ['grant_access'], enabled: false });
    await run(t, 'evt_1', { steps: [ok('apply_payment')] });
    await run(t, 'evt_2');
    expect(await live(t)).toEqual([]);
    expect(await rules(t)).toEqual([{ event_type: 'checkout.session.completed', steps: ['grant_access'], any_of: [], enabled: false, source: 'user' }]);
    await run(t, 'evt_3', { type: 'payment_intent.succeeded', steps: [ok('apply_payment')] }); // no starter for this type
    expect(await rules(t)).toHaveLength(1);
    await run(other, 'evt_x'); // same type, another tenant: no rule there
    expect(await live(other)).toEqual([]);
    expect(await rules(other)).toEqual([]);
  });
});

describe('detection, recovery, order', () => {
  it('retry then success → auto-resolve with one recovery alert; a retry that fails the same way is a replay, not a recount', async () => {
    const t = await tenant();
    await addRule(t, { type: 'invoice.paid', steps: ['apply_payment'] });
    await run(t, 'evt_1', { type: 'invoice.paid' });
    await run(t, 'evt_1', { type: 'invoice.paid', steps: [bad('apply_payment', 'db_zero_rows')] });
    expect((await live(t))[0]).toMatchObject({ status: 'open', occurrence_count: 1 });
    await run(t, 'evt_1', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    expect((await live(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect(await alerts(t)).toEqual(['opened', 'resolved']);
  });

  it('order-independent: the satisfying delivery first or last ends in the same state (no open incident)', async () => {
    const a = await tenant();
    const b = await tenant();
    for (const t of [a, b]) await addRule(t, { type: 'invoice.paid', steps: ['apply_payment'] });
    await run(a, 'evt_1', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    await run(a, 'evt_1', { type: 'invoice.paid' }); // a late, failing duplicate of an event that already succeeded
    await run(b, 'evt_1', { type: 'invoice.paid' });
    await run(b, 'evt_1', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    expect((await live(a)).filter((i) => i.status !== 'resolved')).toEqual([]);
    expect((await live(b)).filter((i) => i.status !== 'resolved')).toEqual([]);
    expect(await live(a)).toEqual([]); // never opened at all: no open→instant-recover noise
    expect(await alerts(a)).toEqual([]);
  });

  it('a skipped duplicate never violates a rule', async () => {
    const t = await tenant();
    await addRule(t, { type: 'invoice.paid', steps: ['apply_payment'] });
    await run(t, 'evt_1', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    await run(t, 'evt_1', { type: 'invoice.paid', outcome: 'skipped_duplicate' });
    expect(await live(t)).toEqual([]);
  });

  it('one incident for several events; it resolves only when EVERY linked event has recovered', async () => {
    const t = await tenant();
    await addRule(t, { type: 'invoice.paid', steps: ['apply_payment'] });
    await run(t, 'evt_a', { type: 'invoice.paid' });
    await run(t, 'evt_b', { type: 'invoice.paid' });
    expect(await live(t)).toHaveLength(1);
    expect((await live(t))[0]).toMatchObject({ status: 'open', occurrence_count: 2 });
    await run(t, 'evt_a', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    expect((await live(t))[0]?.status).toBe('open');
    await run(t, 'evt_b', { type: 'invoice.paid', steps: [ok('apply_payment')] });
    expect((await live(t))[0]).toMatchObject({ status: 'resolved', resolved_by: 'auto' });
    expect(await alerts(t)).toEqual(['opened', 'resolved']);
  });

  it('any_of: one of the listed steps is enough; none is a violation; a failed one does not count', async () => {
    const t = await tenant();
    await addRule(t, { type: 'invoice.paid', steps: ['record_invoice'], anyOf: ['grant_access', 'no_action_needed'] });
    await run(t, 'e1', { type: 'invoice.paid', steps: [ok('record_invoice'), ok('no_action_needed')] });
    expect(await live(t)).toEqual([]);
    await run(t, 'e2', { type: 'invoice.paid', steps: [ok('record_invoice'), bad('grant_access')] });
    const [inc] = await live(t);
    expect(inc?.status).toBe('open');
    const last_evidence = await evidenceOf(inc?.id);
    expect(last_evidence).toMatchObject({ any_of_steps: 'grant_access, no_action_needed', missing_steps: 'one of grant_access/no_action_needed' });
  });

  it('a family rule applies to its members; an exact rule (even a disabled one) overrides the family', async () => {
    const t = await tenant();
    await addRule(t, { type: 'customer.subscription.*', steps: ['sync_subscription'] });
    await addRule(t, { type: 'customer.subscription.deleted', steps: ['revoke_access'], enabled: false });
    await run(t, 'e1', { type: 'customer.subscription.updated' });
    expect((await live(t)).map((i) => i.subject_key)).toEqual(['stripe:customer.subscription.updated']);
    await run(t, 'e2', { type: 'customer.subscription.deleted' }); // exact disabled rule wins over the family
    await run(t, 'e3', { type: 'customer.subscription' }); // a family never matches its own prefix
    expect(await live(t)).toHaveLength(1);
  });
});

describe('concurrency', () => {
  it('parallel detect jobs for deliveries of one event: one auto rule, one incident, no error', async () => {
    const t = await tenant();
    const ds = [uuid(), uuid(), uuid(), uuid()];
    for (const [i, d] of ds.entries()) {
      await ingest(env, t, [rec.start(d), rec.verified(d, 'evt_p', { event_type: 'invoice.paid' }), rec.finish(d, 'processed', { signature: 'valid', steps: i % 2 === 0 ? [bad('apply_payment')] : [ok('apply_payment')] })]);
    }
    await Promise.all(ds.map((d) => detect(t, d)));
    expect(await rules(t)).toHaveLength(1);
    expect((await live(t)).filter((i) => i.status === 'open')).toEqual([]); // a satisfying delivery exists, whatever the order
  });
});

describe('SQL ↔ reference parity', () => {
  // The rule semantics live in ONE SQL fragment; this pins it to the plain statement of the rule on random inputs.
  const reference = (rule: { steps: string[]; anyOf: string[] }, steps: Step[]): boolean => {
    const okNames = new Set(steps.filter((s) => s.ok).map((s) => s.name));
    return rule.steps.every((n) => okNames.has(n)) && (rule.anyOf.length === 0 || rule.anyOf.some((n) => okNames.has(n)));
  };
  it('eventSatisfiesRule agrees with the reference on 60 random cases', async () => {
    const t = await tenant();
    let seed = 7;
    const rnd = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed % n; };
    const names = ['a', 'b', 'c', 'd'];
    const pick = (max: number): string[] => [...new Set(Array.from({ length: rnd(max + 1) }, () => names[rnd(names.length)] ?? 'a'))];
    for (let i = 0; i < 60; i++) {
      const rule = { steps: pick(3), anyOf: pick(3) };
      const steps: Step[] = Array.from({ length: rnd(5) }, () => ({ name: names[rnd(names.length)] ?? 'a', ok: rnd(3) > 0, ms: 1 }));
      const e = `evt_p${i}`;
      const d = uuid();
      await ingest(env, t, [rec.start(d), rec.verified(d, e), rec.finish(d, 'processed', { signature: 'valid', ...(steps.length > 0 ? { steps } : {}) })]);
      const got = await withWorkerTx(env.worker, t.projectId, (tx) => eventSatisfiesRule(tx, { environmentId: t.environmentId, provider: 'stripe', eventId: e, rule }));
      expect(got, JSON.stringify({ rule, steps })).toBe(reference(rule, steps));
    }
  }, 120_000);

  it('loadStepRule agrees with stepRuleMatches: exact beats family, longest family wins, `_` is literal', async () => {
    const t = await tenant();
    const types = ['a.*', 'a.b.*', 'a_b.*', 'a.b.c'];
    for (const type of types) await addRule(t, { type, steps: ['s'] });
    const events = ['a.b.c', 'a.b.d', 'a.x', 'axb.c', 'a_b.c', 'xyz.q', 'a', 'a.b', 'x.y']; // `_` is a LIKE wildcard: axb.c must NOT match a_b.*
    for (const ev of events) {
      const got = await withWorkerTx(env.worker, t.projectId, (tx) => loadStepRule(tx, t.environmentId, 'stripe', ev));
      const matching = types.filter((r) => stepRuleMatches(r, ev));
      const want = matching.includes(ev) ? ev : [...matching].sort((p, q) => q.length - p.length)[0];
      const gotType = got === null ? undefined : (await env.q<{ event_type: string }>('SELECT event_type FROM expected_step_rules WHERE id = $1', [got.id]))[0]?.event_type;
      expect(gotType, ev).toBe(want);
    }
  });
});

