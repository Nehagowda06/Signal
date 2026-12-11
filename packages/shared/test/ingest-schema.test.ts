import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { countStripped, ingestRecord } from '../src';

const d = randomUUID();
const ok = { kind: 'finish', delivery_id: d, provider: 'stripe', outcome: 'processed' };

describe('ingestRecord allowlist', () => {
  it('accepts each kind', () => {
    const recs = [
      { kind: 'start', delivery_id: d, provider: 'stripe', started_at: '2026-01-01T00:00:00Z', sdk: { version: '1.0.0', runtime: 'node', instance: randomUUID() }, deploy_env: 'production', synthetic: false },
      { kind: 'verified', delivery_id: d, provider: 'custom:acme-pay', event_id: 'evt_123', event_type: 'invoice.paid', livemode: true, object_type: 'invoice', object_id: 'in_1' },
      { kind: 'reject', delivery_id: d, provider: 'github', reason: 'bad_signature' },
      { ...ok, error: { code: 'db_error', class: 'Error', message: 'x' }, steps: [{ name: 'update_sub', ok: true, ms: 5, rows: 1 }] },
      { kind: 'call', delivery_id: d, provider: 'stripe', seq: 0, method: 'POST', host: 'api.stripe.com', status: 200, ms: 40, timeout_set: true, outcome: 'ok' },
      { kind: 'sdk_health', sdk_instance: randomUUID(), dropped: 0, retried: 2 },
    ];
    for (const r of recs) expect(ingestRecord.safeParse(r).success, JSON.stringify(r)).toBe(true);
  });

  it.each([
    ['bad uuid', { ...ok, delivery_id: 'nope' }],
    ['bad provider', { ...ok, provider: 'Stripe' }],
    ['provider custom bad slug', { ...ok, provider: 'custom:' }],
    ['unknown kind', { ...ok, kind: 'x' }],
    ['bad outcome', { ...ok, outcome: 'ok' }],
    ['http status out of range', { ...ok, http_status_returned: 99 }],
    ['duration too large', { ...ok, duration_ms: 3_600_001 }],
    ['21 steps', { ...ok, steps: Array.from({ length: 21 }, () => ({ name: 's', ok: true, ms: 1 })) }],
    ['step name with space', { ...ok, steps: [{ name: 'a b', ok: true, ms: 1 }] }],
    ['event_type uppercase', { kind: 'verified', delivery_id: d, provider: 'stripe', event_id: 'e', event_type: 'Invoice.Paid' }],
    ['event_id too long', { kind: 'verified', delivery_id: d, provider: 'stripe', event_id: 'e'.repeat(101), event_type: 'a' }],
    ['call host with path', { kind: 'call', delivery_id: d, provider: 'stripe', seq: 0, method: 'GET', host: 'api.x.com/v1?k=1', ms: 1, timeout_set: false, outcome: 'ok' }],
    ['call seq 50', { kind: 'call', delivery_id: d, provider: 'stripe', seq: 50, method: 'GET', host: 'a.b', ms: 1, timeout_set: false, outcome: 'ok' }],
    ['reject reason free text', { kind: 'reject', delivery_id: d, provider: 'stripe', reason: 'Bad sig for user@x.com' }],
    ['reject has no event_id slot but needs reason', { kind: 'reject', delivery_id: d, provider: 'stripe' }],
  ])('rejects %s', (_n, rec) => {
    expect(ingestRecord.safeParse(rec).success).toBe(false);
  });

  it('strips unknown fields (project_id, headers, raw body) and counts them', () => {
    const raw = { ...ok, project_id: randomUUID(), headers: { authorization: 'x' }, body: '{"card":1}', error: { code: 'e', stack: 's' }, steps: [{ name: 'a', ok: true, ms: 1, secret: 'x' }] };
    const r = ingestRecord.parse(raw);
    expect(JSON.stringify(r)).not.toMatch(/project_id|authorization|card|stack|secret/);
    expect(countStripped(raw, r)).toBe(5); // project_id, headers, body, error.stack, steps[0].secret
  });
});
