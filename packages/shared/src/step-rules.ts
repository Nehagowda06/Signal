// Expected-step rules (P2.4): vocabulary shared by db (stores), worker (evaluates, auto-adds) and api (dashboard CRUD).
// Web-standard only. A rule: processed delivery of (provider, event type) must report `steps` ALL ok, and ONE of `anyOf` ok when
// anyOf is non-empty. Event type: exact, or a family `prefix.*` (exact beats family; a disabled exact rule overrides a family).

export const STEP_RULE_LIMITS = { stepsMax: 10, rulesPerEnvironment: 50, stepNameMax: 64, eventTypeMax: 100 } as const;
export const STEP_RULE_SOURCES = ['auto', 'user'] as const;
export type StepRuleSource = (typeof STEP_RULE_SOURCES)[number];

/**
 * Starter step names (user-approved 2026-12-11). Quickstart code (P2.8) and customers paste these into handlers; renaming one
 * breaks pasted code. The first processed, verified delivery that reports one of them for its event type switches the rule on.
 * Deliberately absent: payment_intent.succeeded (many apps do nothing there, so no default).
 */
const STARTER: ReadonlyMap<string, readonly string[]> = new Map([
  ['stripe:checkout.session.completed', ['apply_payment']],
  ['stripe:invoice.paid', ['apply_payment']],
  ['stripe:invoice.payment_failed', ['flag_payment_failed']],
  ['stripe:customer.subscription.created', ['sync_subscription']],
  ['stripe:customer.subscription.updated', ['sync_subscription']],
  ['stripe:customer.subscription.deleted', ['revoke_access']],
  ['stripe:charge.refunded', ['apply_refund']],
  // P2.7: Resend reports an email delivered / bounced; the app should record it. (complained, delivery_delayed: no default.)
  ['resend:email.delivered', ['email_status_update']],
  ['resend:email.bounced', ['email_status_update']],
]);
// A Map keyed by provider:type, never an object: event types come from customer data (`constructor` must not hit a prototype).
export const starterStepsFor = (provider: string, eventType: string): readonly string[] => STARTER.get(`${provider}:${eventType}`) ?? [];
export const STARTER_STEP_RULES: readonly { provider: string; eventType: string; steps: readonly string[] }[] =
  [...STARTER].map(([k, steps]) => ({ provider: k.slice(0, k.indexOf(':')), eventType: k.slice(k.indexOf(':') + 1), steps }));

/**
 * Incident kind a missed rule opens. The rule table has no kind column: the provider decides. Resend rules are about email status
 * (own kind, own alert subject); everything else is a payment-style "event arrived, app did not apply it".
 */
export const stepRuleIncidentKind = (provider: string): 'payment_not_applied' | 'email_status_not_applied' =>
  provider === 'resend' ? 'email_status_not_applied' : 'payment_not_applied';

export const STEP_RULE_EVENT_TYPE_RE = /^[A-Za-z0-9_:.-]{1,98}(?:\.\*)?$/;
export const STEP_RULE_STEP_RE = /^[a-z0-9_.:-]{1,64}$/;

/** `customer.subscription.*` matches `customer.subscription.updated`, never `customer.subscription` itself. */
export function stepRuleMatches(ruleEventType: string, eventType: string): boolean {
  if (ruleEventType === eventType) return true;
  return ruleEventType.endsWith('.*') && eventType.startsWith(ruleEventType.slice(0, -1));
}
