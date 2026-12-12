// Form ↔ API shape of an expected-step rule. The server validates everything again; this only turns text into the right types
// and says what is wrong in plain words. Same patterns as the server (packages/shared/src/step-rules.ts).

export const STEP_RULE_PROVIDERS = [['stripe', 'Stripe'], ['resend', 'Resend'], ['github', 'GitHub']];
export const EMPTY_RULE = { provider: 'stripe', eventType: '', steps: '', anyOf: '' };
export const EVENT_TYPE_RE = /^[A-Za-z0-9_:.-]{1,98}(?:\.\*)?$/;
export const STEP_RE = /^[a-z0-9_.:-]{1,64}$/;
const MAX_NAMES = 10;

/** "apply_payment, record_invoice" → ['apply_payment', 'record_invoice'] (commas, spaces or new lines; a repeat is dropped). */
export function parseStepNames(text, what) {
  const names = [...new Set(String(text).split(/[\s,]+/).filter(Boolean))];
  if (names.length > MAX_NAMES) throw new Error(`${what}: at most ${MAX_NAMES} step names.`);
  const bad = names.find(name => !STEP_RE.test(name));
  if (bad !== undefined) throw new Error(`${what}: "${bad.slice(0, 40)}" is not a step name. Use lower-case letters, digits and _ . : - (up to 64).`);
  return names;
}

export function ruleBodyOf(form) {
  const eventType = form.eventType.trim();
  if (!EVENT_TYPE_RE.test(eventType)) throw new Error('Event type: use a name like checkout.session.completed, or customer.subscription.* for a whole family.');
  const steps = parseStepNames(form.steps, 'Required steps');
  const anyOf = parseStepNames(form.anyOf, 'One of');
  if (steps.length + anyOf.length === 0) throw new Error('Name at least one required step, or a "one of" list.');
  return { provider: form.provider, eventType, steps, anyOf, enabled: true };
}

/** The rule as a sentence; names are shown as text only. */
export function ruleText(rule) {
  const parts = [];
  if (rule.steps.length > 0) parts.push(`must report: ${rule.steps.join(', ')}`);
  if (rule.anyOf.length > 0) parts.push(`and at least one of: ${rule.anyOf.join(', ')}`);
  return parts.join(' · ');
}

export const RULE_SOURCE_TEXT = {
  auto: 'Switched on because your handler reported this step',
  user: 'Set by you',
};

/** Flip on/off; the rest of the rule is sent back unchanged. */
export const toggledBody = rule => ({ provider: rule.provider, eventType: rule.eventType, steps: rule.steps, anyOf: rule.anyOf, enabled: !rule.enabled });
