import { describe, expect, it } from 'vitest';
import { fixGuide, type DeliveryFacts, type Finding, type FixCode } from '@signal/shared';
import { detectAll, type DetectContext } from '../src/detectors';

// Guide ↔ detector contract: the evidence keys the detectors really emit must line up with each code's allowlisted
// fields, so the dashboard/mail show real details (a typo in either side would silently show nothing).
const NOW = new Date('2026-12-10T12:00:00.000Z');
const CTX: DetectContext = {
  now: NOW, slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000,
};
const facts = (o: Partial<DeliveryFacts>): DeliveryFacts => ({
  projectId: 'p', environmentId: 'e', deliveryId: '11111111-1111-4111-8111-111111111111', provider: 'stripe', eventId: 'evt_1', eventType: 'invoice.paid',
  signature: 'valid', outcome: 'processed', durationMs: 100, errorClass: null, errorCode: null, errorMessage: null, synthetic: false, envMismatch: false,
  firstReceivedAt: NOW, sdkInstance: null, calls: [], eventProcessedDeliveries: 1, sdkDrops: false, ...o,
});
const only = (fs: Finding[], kind: string): Finding => {
  const f = fs.find((x) => x.kind === kind);
  if (!f) throw new Error(`no ${kind} finding`);
  return f;
};

const ROWS: { name: string; f: Partial<DeliveryFacts>; kind: Finding['kind']; code: FixCode; keys: string[] }[] = [
  { name: 'failed (stripe signature error)', f: { outcome: 'failed', errorClass: 'StripeSignatureVerificationError', errorMessage: 'No signatures found matching the expected signature for payload.' }, kind: 'failed', code: 'SIG_INVALID', keys: ['provider', 'event_type', 'error_class', 'error_message'] },
  { name: 'failed (unknown error)', f: { outcome: 'failed', errorClass: 'TypeError', errorMessage: 'x is undefined' }, kind: 'failed', code: 'PROC_UNHANDLED', keys: ['error_class', 'error_message'] },
  { name: 'failed (ctx.db error step, P2.3)', f: { outcome: 'failed', errorClass: 'Error', errorMessage: 'write failed', failedStep: { name: 'update_subscription', code: 'db_error:42501' } }, kind: 'failed', code: 'PROC_DB_ERROR', keys: ['failed_step', 'step_code', 'error_message'] },
  { name: 'failed (ctx.db zero rows step, P2.3)', f: { outcome: 'failed', errorClass: 'Error', errorMessage: 'no row updated', failedStep: { name: 'update_subscription', code: 'db_zero_rows' } }, kind: 'failed', code: 'PROC_DB_ZERO_ROWS', keys: ['failed_step', 'step_code', 'error_message'] },
  { name: 'signature_invalid', f: { signature: 'invalid', outcome: null, eventId: null }, kind: 'signature_invalid', code: 'SIG_INVALID', keys: ['provider'] },
  { name: 'unverified', f: { signature: 'not_checked', eventId: null }, kind: 'unverified', code: 'SIG_UNVERIFIED', keys: ['provider'] },
  { name: 'double_processed', f: { eventProcessedDeliveries: 2 }, kind: 'double_processed', code: 'DUP_DOUBLE_PROCESSED', keys: ['provider', 'event_type', 'processed_deliveries'] },
  { name: 'incomplete', f: { outcome: null, firstReceivedAt: new Date(NOW.getTime() - 400_000) }, kind: 'incomplete', code: 'PROC_INCOMPLETE', keys: ['age_ms', 'deadline_ms', 'sdk_dropped_telemetry'] },
  { name: 'slow', f: { provider: 'github', durationMs: 9000 }, kind: 'slow', code: 'PROC_SLOW', keys: ['duration_ms', 'provider_timeout_ms'] },
  { name: 'env_mismatch', f: { envMismatch: true }, kind: 'env_mismatch', code: 'ENV_MODE_MISMATCH', keys: ['provider'] },
  { name: 'outbound_no_timeout', f: { calls: [{ seq: 0, host: 'api.example.com', status: 200, ms: 10, timeoutSet: false, outcome: 'ok' }] }, kind: 'outbound_no_timeout', code: 'NET_NO_TIMEOUT', keys: ['host'] },
  { name: 'outbound_timeout', f: { calls: [{ seq: 0, host: 'api.example.com', status: null, ms: 9000, timeoutSet: true, outcome: 'timeout' }] }, kind: 'outbound_timeout', code: 'NET_TIMEOUT', keys: ['host', 'ms'] },
  { name: 'outbound_http_error', f: { calls: [{ seq: 0, host: 'api.example.com', status: 503, ms: 30, timeoutSet: true, outcome: 'http_error' }] }, kind: 'outbound_http_error', code: 'NET_HTTP_ERROR', keys: ['host', 'status', 'ms'] },
  { name: 'outbound_slow', f: { calls: [{ seq: 0, host: 'api.example.com', status: 200, ms: 6000, timeoutSet: true, outcome: 'ok' }] }, kind: 'outbound_slow', code: 'NET_SLOW', keys: ['host', 'ms', 'threshold_ms'] },
];

describe('fix guide ↔ real detector evidence', () => {
  it.each(ROWS)('$name → $code, every real evidence key is displayable', ({ f, kind, code, keys }) => {
    const finding = only(detectAll(facts(f), CTX), kind);
    const g = fixGuide({ kind: finding.kind, evidence: finding.evidence });
    expect(g.code).toBe(code);
    const shown = g.evidence.map((e) => e.key);
    for (const k of keys) {
      expect(Object.keys(finding.evidence)).toContain(k); // detector really emits it
      expect(shown).toContain(k); // …and the guide really shows it
    }
  });

  it('every detector evidence key is either shown by the guide or deliberately not (nothing silently lost)', () => {
    const hidden = new Set<string>();
    for (const r of ROWS) {
      const finding = only(detectAll(facts(r.f), CTX), r.kind);
      const g = fixGuide({ kind: finding.kind, evidence: finding.evidence });
      for (const k of Object.keys(finding.evidence)) if (!g.evidence.some((e) => e.key === k)) hidden.add(`${r.kind}:${k}`);
    }
    // method_calls_without_timeout (always true for this kind) and `ratio` (our setting) are implied by the title/text.
    expect([...hidden].sort()).toEqual(['outbound_no_timeout:method_calls_without_timeout', 'slow:ratio']);
  });
});
