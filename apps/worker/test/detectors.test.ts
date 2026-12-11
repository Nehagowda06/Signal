import { describe, expect, it } from 'vitest';
import { incompleteDeadlineMs, type DeliveryFacts, type Finding } from '@signal/shared';
import { detectAll, doubleProcessed, envMismatch, failed, incomplete, outbound, signatureInvalid, slow, unverified, type DetectContext, type Detector } from '../src/detectors';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const CTX: DetectContext = {
  now: NOW, slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000,
};
const D = '11111111-1111-4111-8111-111111111111';

function facts(o: Partial<DeliveryFacts> = {}): DeliveryFacts {
  return {
    projectId: 'p', environmentId: 'e', deliveryId: D, provider: 'stripe', eventId: 'evt_1', eventType: 'invoice.paid', signature: 'valid',
    outcome: 'processed', durationMs: 100, errorClass: null, errorCode: null, errorMessage: null, synthetic: false, envMismatch: false,
    firstReceivedAt: NOW, sdkInstance: null, calls: [], eventProcessedDeliveries: 1, sdkDrops: false, ...o,
  };
}
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const kinds = (fs: Finding[]): string[] => fs.map((f) => f.kind);

interface Row { name: string; det: Detector; f: Partial<DeliveryFacts>; ctx?: Partial<DetectContext>; expect: string[] }

const TABLE: Row[] = [
  // failed
  { name: 'failed: outcome failed', det: failed, f: { outcome: 'failed' }, expect: ['failed'] },
  { name: 'failed: processed → none', det: failed, f: { outcome: 'processed' }, expect: [] },
  { name: 'failed: unfinished → none', det: failed, f: { outcome: null }, expect: [] },
  { name: 'failed: skipped_duplicate → none', det: failed, f: { outcome: 'skipped_duplicate' }, expect: [] },
  // signature_invalid
  { name: 'signature_invalid: invalid', det: signatureInvalid, f: { signature: 'invalid', outcome: null, eventId: null }, expect: ['signature_invalid'] },
  { name: 'signature_invalid: valid → none', det: signatureInvalid, f: { signature: 'valid' }, expect: [] },
  { name: 'signature_invalid: not_checked → none', det: signatureInvalid, f: { signature: 'not_checked' }, expect: [] },
  // unverified
  { name: 'unverified: finished without verify', det: unverified, f: { signature: 'not_checked', outcome: 'processed', eventId: null }, expect: ['unverified'] },
  { name: 'unverified: failed + not_checked also flagged', det: unverified, f: { signature: 'not_checked', outcome: 'failed', eventId: null }, expect: ['unverified'] },
  { name: 'unverified: not finished yet → none', det: unverified, f: { signature: 'not_checked', outcome: null }, expect: [] },
  { name: 'unverified: valid → none', det: unverified, f: { signature: 'valid' }, expect: [] },
  { name: 'unverified: invalid → none (own kind)', det: unverified, f: { signature: 'invalid', outcome: 'failed' }, expect: [] },
  // double_processed
  { name: 'double_processed: 2 distinct processed', det: doubleProcessed, f: { eventProcessedDeliveries: 2 }, expect: ['double_processed'] },
  { name: 'double_processed: 5 → still one finding', det: doubleProcessed, f: { eventProcessedDeliveries: 5 }, expect: ['double_processed'] },
  { name: 'double_processed: 1 → none', det: doubleProcessed, f: { eventProcessedDeliveries: 1 }, expect: [] },
  { name: 'double_processed: untrusted event → none', det: doubleProcessed, f: { eventId: null, eventProcessedDeliveries: null }, expect: [] },
  // incomplete (stripe: default 300 s + 60 s grace = 360 s; github: 3×10 s + 60 s = 90 s)
  { name: 'incomplete: exactly at deadline → none', det: incomplete, f: { outcome: null, firstReceivedAt: ago(360_000) }, expect: [] },
  { name: 'incomplete: 1 ms past deadline', det: incomplete, f: { outcome: null, firstReceivedAt: ago(360_001) }, expect: ['incomplete'] },
  { name: 'incomplete: github per-provider deadline (90 s)', det: incomplete, f: { provider: 'github', outcome: null, firstReceivedAt: ago(90_001) }, expect: ['incomplete'] },
  { name: 'incomplete: github not yet at 90 s', det: incomplete, f: { provider: 'github', outcome: null, firstReceivedAt: ago(90_000) }, expect: [] },
  { name: 'incomplete: resend (30 s×3+60 s = 150 s) not yet', det: incomplete, f: { provider: 'resend', outcome: null, firstReceivedAt: ago(150_000) }, expect: [] },
  { name: 'incomplete: custom uses default deadline', det: incomplete, f: { provider: 'custom:acme', outcome: null, firstReceivedAt: ago(360_001) }, expect: ['incomplete'] },
  { name: 'incomplete: finished → none', det: incomplete, f: { outcome: 'processed', firstReceivedAt: ago(9_999_999) }, expect: [] },
  { name: 'incomplete: invalid signature (reject record) → none', det: incomplete, f: { signature: 'invalid', outcome: null, firstReceivedAt: ago(9_999_999) }, expect: [] },
  // slow (github documented 10 s → 8 s threshold)
  { name: 'slow: github at 80% of 10 s', det: slow, f: { provider: 'github', durationMs: 8000 }, expect: ['slow'] },
  { name: 'slow: github just under', det: slow, f: { provider: 'github', durationMs: 7999 }, expect: [] },
  { name: 'slow: resend 24 s of 30 s', det: slow, f: { provider: 'resend', durationMs: 24_000 }, expect: ['slow'] },
  { name: 'slow: stripe timeout undocumented → never fires', det: slow, f: { provider: 'stripe', durationMs: 3_600_000 }, expect: [] },
  { name: 'slow: custom provider → never fires', det: slow, f: { provider: 'custom:x', durationMs: 3_600_000 }, expect: [] },
  { name: 'slow: no duration → none', det: slow, f: { provider: 'github', durationMs: null }, expect: [] },
  { name: 'slow: unfinished → none', det: slow, f: { provider: 'github', durationMs: 9000, outcome: null }, expect: [] },
  // env_mismatch
  { name: 'env_mismatch: flagged', det: envMismatch, f: { envMismatch: true }, expect: ['env_mismatch'] },
  { name: 'env_mismatch: not flagged', det: envMismatch, f: { envMismatch: false }, expect: [] },
  // outbound
  { name: 'outbound: no timeout set', det: outbound, f: { calls: [{ seq: 0, host: 'api.example.com', status: 200, ms: 50, timeoutSet: false, outcome: 'ok' }] }, expect: ['outbound_no_timeout'] },
  { name: 'outbound: timeout outcome', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: null, ms: 9000, timeoutSet: true, outcome: 'timeout' }] }, expect: ['outbound_timeout'] },
  { name: 'outbound: http_error', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: 502, ms: 20, timeoutSet: true, outcome: 'http_error' }] }, expect: ['outbound_http_error'] },
  { name: 'outbound: slow ok call at threshold', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: 200, ms: 5000, timeoutSet: true, outcome: 'ok' }] }, expect: ['outbound_slow'] },
  { name: 'outbound: just under threshold', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: 200, ms: 4999, timeoutSet: true, outcome: 'ok' }] }, expect: [] },
  { name: 'outbound: healthy call with timeout → none', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: 200, ms: 10, timeoutSet: true, outcome: 'ok' }] }, expect: [] },
  { name: 'outbound: network/aborted outcomes are not in the spec kinds', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: null, ms: 10, timeoutSet: true, outcome: 'network' }, { seq: 1, host: 'a.io', status: null, ms: 10, timeoutSet: true, outcome: 'aborted' }] }, expect: [] },
  { name: 'outbound: timeout w/o timeout_set → both kinds', det: outbound, f: { calls: [{ seq: 0, host: 'a.io', status: null, ms: 9000, timeoutSet: false, outcome: 'timeout' }] }, expect: ['outbound_no_timeout', 'outbound_timeout'] },
];

describe('detectors (pure, table-driven)', () => {
  it.each(TABLE)('$name', ({ det, f, ctx, expect: want }) => {
    expect(kinds(det(facts(f), { ...CTX, ...ctx })).sort()).toEqual([...want].sort());
  });

  it('outbound: one finding per (kind, host) per delivery; distinct hosts separate; link keys unique', () => {
    const call = (seq: number, host: string) => ({ seq, host, status: 200, ms: 10, timeoutSet: false, outcome: 'ok' });
    const out = outbound(facts({ calls: [call(0, 'a.io'), call(1, 'a.io'), call(2, 'b.io')] }), CTX);
    expect(out).toHaveLength(2);
    expect(new Set(out.map((f) => f.linkKey)).size).toBe(2);
    expect(out.map((f) => f.subjectKey).sort()).toEqual(['a.io', 'b.io']);
  });

  it('incomplete is a HYPOTHESIS, confidence drops to low when sdk_health shows dropped telemetry', () => {
    const base = { outcome: null, firstReceivedAt: ago(400_000) } as const;
    const [normal] = incomplete(facts(base), CTX);
    const [dropped] = incomplete(facts({ ...base, sdkDrops: true }), CTX);
    expect(normal).toMatchObject({ basis: 'hypothesis', confidence: 'medium' });
    expect(dropped).toMatchObject({ basis: 'hypothesis', confidence: 'low' });
  });

  it('incomplete deadline comes from the provider table (documented timeout × multiplier + grace)', () => {
    expect(incompleteDeadlineMs('github', CTX)).toBe(90_000);
    expect(incompleteDeadlineMs('resend', CTX)).toBe(150_000);
    expect(incompleteDeadlineMs('stripe', CTX)).toBe(360_000);
    expect(incompleteDeadlineMs('custom:foo', CTX)).toBe(360_000);
  });

  it('subject keys: provider:event_type (unknown when absent), bounded; evidence-vs-hypothesis labels', () => {
    const [a] = failed(facts({ outcome: 'failed', eventType: null }), CTX);
    expect(a?.subjectKey).toBe('stripe:unknown');
    expect(a?.basis).toBe('evidence');
    const [b] = failed(facts({ outcome: 'failed', eventType: 'x'.repeat(5000) }), CTX);
    expect(b?.subjectKey.length).toBeLessThanOrEqual(200);
  });

  it('findings use SERVER receive time and trusted identity only', () => {
    const [f] = failed(facts({ outcome: 'failed', firstReceivedAt: ago(5000) }), CTX);
    expect(f?.seenAt.getTime()).toBe(ago(5000).getTime());
    const [g] = failed(facts({ outcome: 'failed', eventId: null }), CTX);
    expect(g?.eventId).toBeNull();
  });

  it('evidence is scrubbed: canary secret / email / CR-LF never survive', () => {
    const secret = ['sk', 'live', 'CANARYCANARYCANARYCANARY'].join('_');
    const [f] = failed(facts({ outcome: 'failed', errorMessage: `boom ${secret} user@example.com\r\nSet-Cookie: a=b`, errorClass: 'Err' }), CTX);
    const text = JSON.stringify(f?.evidence);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('user@example.com');
    expect(text).not.toMatch(/\\r|\\n/);
  });

  it('synthetic deliveries never produce findings (all detectors)', () => {
    const bad = facts({
      synthetic: true, outcome: 'failed', signature: 'not_checked', envMismatch: true, eventProcessedDeliveries: 3, provider: 'github', durationMs: 99_999,
      calls: [{ seq: 0, host: 'a.io', status: 500, ms: 99_999, timeoutSet: false, outcome: 'timeout' }],
    });
    expect(detectAll(bad, CTX)).toEqual([]);
    expect(detectAll({ ...bad, synthetic: false }, CTX).length).toBeGreaterThan(3); // control: same facts DO fire when real
  });

  it('deterministic + pure: same input → deep-equal output, input untouched', () => {
    const f = Object.freeze(facts({ outcome: 'failed', signature: 'not_checked', envMismatch: true, calls: Object.freeze([{ seq: 0, host: 'a.io', status: 500, ms: 6000, timeoutSet: false, outcome: 'http_error' }]) }));
    const a = detectAll(f, CTX);
    const b = detectAll(f, CTX);
    expect(b).toEqual(a);
    expect(a.length).toBeGreaterThan(3);
  });
});
