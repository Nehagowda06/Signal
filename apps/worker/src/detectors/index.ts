import {
  incompleteDeadlineMs, providerTimeoutMs, scrubText, SEVERITY_BY_KIND, stepRuleIncidentKind,
  type DeliveryFacts, type DetectSettings, type EvidenceValue, type Finding, type IncidentKind,
} from '@signal/shared';

// Detectors are PURE + deterministic: fn(facts, ctx) → findings. No I/O, no clock reads (now is data), no randomness.
// Synthetic (test-event) deliveries are never evidence (docs/detectors.md). Client duration is untrusted (I13) but is the
// only signal for `slow`: labeled confidence medium. Server clock only for ages.

export interface DetectContext extends DetectSettings {
  now: Date;
}

export type Detector = (f: DeliveryFacts, ctx: DetectContext) => Finding[];

const clip = (s: string | null, max = 200): string | null => (s === null ? null : scrubText(s, max));
export const subjectOf = (provider: string, eventType: string | null): string => scrubText(`${provider}:${eventType ?? 'unknown'}`, 200);

interface Parts {
  kind: IncidentKind;
  subjectKey: string;
  linkKey: string;
  evidence: Record<string, EvidenceValue>;
  basis?: Finding['basis'];
  confidence?: Finding['confidence'];
}

function make(f: DeliveryFacts, p: Parts): Finding {
  return {
    kind: p.kind, subjectKey: p.subjectKey, severity: SEVERITY_BY_KIND[p.kind], basis: p.basis ?? 'evidence',
    confidence: p.confidence ?? 'high', linkKey: p.linkKey, provider: f.provider, eventId: f.eventId, deliveryId: f.deliveryId,
    seenAt: f.firstReceivedAt, evidence: { provider: f.provider, event_type: clip(f.eventType), ...p.evidence },
  };
}

const dLink = (f: DeliveryFacts): string => `d:${f.deliveryId}`;

/** Handler finished with outcome=failed. Evidence: SDK saw the handler fail (class/code/message scrubbed). */
export const failed: Detector = (f) =>
  f.outcome === 'failed'
    ? [make(f, {
      kind: 'failed', subjectKey: subjectOf(f.provider, f.eventType), linkKey: dLink(f),
      evidence: {
        error_class: clip(f.errorClass, 80), error_code: clip(f.errorCode, 80), error_message: clip(f.errorMessage),
        ...(f.failedStep ? { failed_step: clip(f.failedStep.name, 64), step_code: clip(f.failedStep.code, 64) } : {}),
      },
    })]
    : [];

/**
 * P2.4: a processed delivery of a trusted event whose reported steps do not satisfy the environment's enabled rule, and no other
 * delivery of the same event does (so the outcome does not depend on arrival order). One finding per EVENT (link e:…): a provider
 * retry that fails the same way is a replay, not a recount. Evidence = the step list. A rule exists only when a user or a starter
 * step name switched it on, so an unannotated handler never reaches here.
 */
export const stepMissing: Detector = (f) => {
  const rule = f.stepRule;
  if (rule === undefined || f.eventId === null || f.outcome !== 'processed' || f.ruleEventSatisfied !== false) return [];
  const reported = f.steps ?? [];
  const ok = new Set(reported.filter((s) => s.ok).map((s) => s.name));
  const missing = rule.steps.filter((n) => !ok.has(n));
  if (rule.anyOf.length > 0 && !rule.anyOf.some((n) => ok.has(n))) missing.push(`one of ${rule.anyOf.join('/')}`);
  return [make(f, {
    kind: stepRuleIncidentKind(f.provider), subjectKey: subjectOf(f.provider, f.eventType), linkKey: `e:${f.provider}:${f.eventId}`,
    evidence: {
      required_steps: clip(rule.steps.join(', ') || '-'),
      ...(rule.anyOf.length > 0 ? { any_of_steps: clip(rule.anyOf.join(', ')) } : {}),
      missing_steps: clip(missing.join(', ')),
      reported_steps: clip(reported.length === 0 ? 'none' : reported.slice(0, 20).map((s) => (s.ok ? s.name : `${s.name} (failed)`)).join(', ')),
      ...(f.failedStep ? { failed_step: clip(f.failedStep.name, 64), step_code: clip(f.failedStep.code, 64) } : {}),
    },
  })];
};

/** Reject record: provider's signature check failed in the customer's handler. */
export const signatureInvalid: Detector = (f) =>
  f.signature === 'invalid'
    ? [make(f, { kind: 'signature_invalid', subjectKey: scrubText(f.provider, 200), linkKey: dLink(f), evidence: f.rejectReason ? { reason: clip(f.rejectReason, 40) } : {} })]
    : [];

/** Finished without ever calling verify: anyone could forge this call (security finding). */
export const unverified: Detector = (f) =>
  f.outcome !== null && f.signature === 'not_checked'
    ? [make(f, { kind: 'unverified', subjectKey: scrubText(f.provider, 200), linkKey: dLink(f), evidence: { outcome: f.outcome } })]
    : [];

/** ≥2 distinct deliveries of one VERIFIED event ended `processed`: side effects ran more than once. Event-level. */
export const doubleProcessed: Detector = (f) =>
  f.eventId !== null && f.eventProcessedDeliveries !== null && f.eventProcessedDeliveries >= 2
    ? [make(f, {
      kind: 'double_processed', subjectKey: subjectOf(f.provider, f.eventType), linkKey: `e:${f.provider}:${f.eventId}`,
      evidence: { processed_deliveries: f.eventProcessedDeliveries },
    }), ]
    : [];

/**
 * Started, never finished, older than provider deadline + grace. HYPOTHESIS (I11): the handler crashed/timed out OR
 * the finish telemetry was lost. Confidence low when sdk_health shows dropped telemetry.
 */
export const incomplete: Detector = (f, ctx) => {
  if (f.outcome !== null || f.signature === 'invalid') return [];
  const deadline = incompleteDeadlineMs(f.provider, ctx);
  const ageMs = ctx.now.getTime() - f.firstReceivedAt.getTime();
  if (ageMs <= deadline) return [];
  return [make(f, {
    kind: 'incomplete', subjectKey: subjectOf(f.provider, f.eventType), linkKey: dLink(f), basis: 'hypothesis',
    confidence: f.sdkDrops ? 'low' : 'medium', evidence: { age_ms: ageMs, deadline_ms: deadline, sdk_dropped_telemetry: f.sdkDrops },
  })];
};

/** Reported handler duration ≥ ratio × DOCUMENTED provider timeout. Unknown timeout → never fires (no guessing). */
export const slow: Detector = (f, ctx) => {
  const timeout = providerTimeoutMs(f.provider);
  if (timeout === null || f.durationMs === null || f.outcome === null) return [];
  if (f.durationMs < ctx.slowRatio * timeout) return [];
  return [make(f, {
    kind: 'slow', subjectKey: scrubText(f.provider, 200), linkKey: dLink(f), confidence: 'medium',
    evidence: { duration_ms: f.durationMs, provider_timeout_ms: timeout, ratio: ctx.slowRatio },
  })];
};

/** livemode of the payload contradicts the key's environment (I2: flagged, never rerouted). */
export const envMismatch: Detector = (f) =>
  f.envMismatch ? [make(f, { kind: 'env_mismatch', subjectKey: scrubText(f.provider, 200), linkKey: dLink(f), evidence: {} })] : [];

/** Outbound calls the handler made (host only). One finding per (kind, host) per delivery. */
export const outbound: Detector = (f, ctx) => {
  const out = new Map<string, Finding>();
  const add = (kind: IncidentKind, host: string, evidence: Record<string, EvidenceValue>): void => {
    const subject = scrubText(host, 200);
    const link = `${dLink(f)}:${subject}`;
    const key = `${kind}\0${link}`;
    if (!out.has(key)) out.set(key, make(f, { kind, subjectKey: subject, linkKey: link, evidence: { host: subject, ...evidence } }));
  };
  for (const call of f.calls) {
    if (!call.timeoutSet) add('outbound_no_timeout', call.host, { method_calls_without_timeout: true });
    if (call.outcome === 'timeout') add('outbound_timeout', call.host, { ms: call.ms });
    else if (call.outcome === 'http_error') add('outbound_http_error', call.host, { status: call.status, ms: call.ms });
    else if (call.outcome === 'ok' && call.ms >= ctx.outboundSlowMs) add('outbound_slow', call.host, { ms: call.ms, threshold_ms: ctx.outboundSlowMs });
  }
  return [...out.values()];
};

export const DELIVERY_DETECTORS: readonly Detector[] = [failed, signatureInvalid, unverified, doubleProcessed, incomplete, slow, envMismatch, outbound, stepMissing];

/** Synthetic deliveries (SDK test events) are never evidence. Output order is stable. */
export function detectAll(f: DeliveryFacts, ctx: DetectContext): Finding[] {
  if (f.synthetic) return [];
  return DELIVERY_DETECTORS.flatMap((d) => d(f, ctx));
}
