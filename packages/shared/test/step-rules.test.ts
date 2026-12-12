import { describe, expect, it } from 'vitest';
import {
  ALERT_DEFAULT_LIVE_KINDS, classifyIncident, defaultAlertEnabled, fixGuide, INCIDENT_KINDS, SEVERITY_BY_KIND, STARTER_STEP_RULES, starterStepsFor,
  STEP_RULE_EVENT_TYPE_RE, STEP_RULE_STEP_RE, stepRuleIncidentKind, stepRuleMatches,
} from '../src';

// P2.4 vocabulary: starter step names, family matching, the new kind's defaults and its fix guidance.
describe('starter step names (user-approved 2026-12-11; pasted into customer code: do not rename)', () => {
  it('the five names and the event types they cover', () => {
    expect(Object.fromEntries(STARTER_STEP_RULES.map((r) => [r.eventType, r.steps]))).toEqual({
      'checkout.session.completed': ['apply_payment'], 'invoice.paid': ['apply_payment'], 'invoice.payment_failed': ['flag_payment_failed'],
      'customer.subscription.created': ['sync_subscription'], 'customer.subscription.updated': ['sync_subscription'],
      'customer.subscription.deleted': ['revoke_access'], 'charge.refunded': ['apply_refund'],
      // P2.7 (extended): the Resend starter, one new name.
      'email.delivered': ['email_status_update'], 'email.bounced': ['email_status_update'],
    });
    expect(new Set(STARTER_STEP_RULES.flatMap((r) => r.steps))).toEqual(new Set(['apply_payment', 'sync_subscription', 'revoke_access', 'apply_refund', 'flag_payment_failed', 'email_status_update']));
    expect(STARTER_STEP_RULES.every((r) => (r.provider === 'stripe') === !r.eventType.startsWith('email.'))).toBe(true);
    expect(STARTER_STEP_RULES.filter((r) => r.provider === 'resend').map((r) => r.eventType).sort()).toEqual(['email.bounced', 'email.delivered']);
  });
  it('payment_intent.succeeded has no default (many apps do nothing there); other providers have none', () => {
    expect(starterStepsFor('stripe', 'payment_intent.succeeded')).toEqual([]);
    expect(starterStepsFor('github', 'invoice.paid')).toEqual([]);
    expect(starterStepsFor('stripe', 'invoice.paid')).toEqual(['apply_payment']);
  });
  it('lookup is a map, not an object: prototype names from customer data are never a hit', () => {
    for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(starterStepsFor('stripe', t)).toEqual([]);
      expect(starterStepsFor(t, t)).toEqual([]);
    }
  });
  it('every starter name and type is valid for the rule schema', () => {
    for (const r of STARTER_STEP_RULES) {
      expect(r.eventType).toMatch(STEP_RULE_EVENT_TYPE_RE);
      for (const s of r.steps) expect(s).toMatch(STEP_RULE_STEP_RE);
    }
  });
});

describe('event type matching', () => {
  it.each([
    ['invoice.paid', 'invoice.paid', true],
    ['invoice.paid', 'invoice.paid2', false],
    ['customer.subscription.*', 'customer.subscription.updated', true],
    ['customer.subscription.*', 'customer.subscription.trial.ended', true],
    ['customer.subscription.*', 'customer.subscription', false],
    ['customer.subscription.*', 'customer.subscriptions.x', false],
    ['customer.subscription.*', 'xcustomer.subscription.updated', false],
    ['a_b.*', 'axb.c', false],
    ['a_b.*', 'a_b.c', true],
    ['a.b', 'a.b.c', false],
    ['*', 'anything', false],
  ])('%s vs %s → %s', (rule, event, want) => {
    expect(stepRuleMatches(rule, event)).toBe(want);
  });
});

describe('schema patterns', () => {
  it.each(['invoice.paid', 'customer.subscription.*', 'a'.repeat(98), 'custom:thing-1_x'])('event type %s is valid', (t) => {
    expect(t).toMatch(STEP_RULE_EVENT_TYPE_RE);
  });
  it.each(['', '*', 'a.*.b', 'a b', 'a%b', 'a*', 'a'.repeat(99), 'a\n', 'ä', '.*x'])('event type %j is invalid', (t) => {
    expect(STEP_RULE_EVENT_TYPE_RE.test(t)).toBe(false);
  });
  it.each(['apply_payment', 'a', 'x.y:z-1'])('step %s is valid', (s) => {
    expect(s).toMatch(STEP_RULE_STEP_RE);
  });
  it.each(['', 'Apply', 'a b', 'a;b', 'x'.repeat(65), 'a\n'])('step %j is invalid', (s) => {
    expect(STEP_RULE_STEP_RE.test(s)).toBe(false);
  });
});

describe('payment_not_applied', () => {
  it('is high severity and alerts by default on live (not on test)', () => {
    expect(INCIDENT_KINDS).toContain('payment_not_applied');
    expect(SEVERITY_BY_KIND.payment_not_applied).toBe('high');
    expect(ALERT_DEFAULT_LIVE_KINDS).toContain('payment_not_applied');
    expect(defaultAlertEnabled('live', 'payment_not_applied')).toBe(true);
    expect(defaultAlertEnabled('test', 'payment_not_applied')).toBe(false);
  });
  const base = { provider: 'stripe', event_type: 'invoice.paid', required_steps: 'apply_payment', missing_steps: 'apply_payment', reported_steps: 'log_event' };
  it('guidance: generic missing step, evidence shown, hypotheses labelled; a failed database step gets the more specific database guidance', () => {
    const g = fixGuide({ kind: 'payment_not_applied', evidence: base });
    expect(g).toMatchObject({ code: 'PROC_STEP_MISSING', generic: false });
    expect(g.evidence.map((e) => [e.key, e.value])).toEqual([
      ['provider', 'stripe'], ['event_type', 'invoice.paid'], ['required_steps', 'apply_payment'], ['missing_steps', 'apply_payment'], ['reported_steps', 'log_event'],
    ]);
    expect(g.causes.length).toBeGreaterThan(0);
    expect(classifyIncident({ kind: 'payment_not_applied', evidence: { ...base, failed_step: 'apply_payment', step_code: 'db_error:42501' } }).code).toBe('PROC_DB_ERROR');
    expect(classifyIncident({ kind: 'payment_not_applied', evidence: { ...base, failed_step: 'apply_payment', step_code: 'db_zero_rows' } }).code).toBe('PROC_DB_ZERO_ROWS');
    expect(classifyIncident({ kind: 'payment_not_applied', evidence: { ...base, failed_step: 'apply_payment', step_code: 'pgrst301' } }).code).toBe('PROC_STEP_MISSING');
    expect(classifyIncident({ kind: 'payment_not_applied', evidence: {} }).code).toBe('PROC_STEP_MISSING');
  });
  it('untrusted step names in evidence are scrubbed again, never shown raw', () => {
    const g = fixGuide({ kind: 'payment_not_applied', evidence: { ...base, reported_steps: `ok Bearer ${'x'.repeat(40)} canary@example.com` } });
    const shown = g.evidence.find((e) => e.key === 'reported_steps')?.value ?? '';
    expect(shown).not.toMatch(/canary@example\.com|x{40}/);
  });
});

// P2.7: Resend email status rule. The same engine; the provider picks the incident kind (no kind column on the rule).
describe('email_status_not_applied (P2.7)', () => {
  it('is high severity and alerts by default on live (not on test)', () => {
    expect(INCIDENT_KINDS).toContain('email_status_not_applied');
    expect(SEVERITY_BY_KIND.email_status_not_applied).toBe('high');
    expect(ALERT_DEFAULT_LIVE_KINDS).toContain('email_status_not_applied');
    expect(defaultAlertEnabled('live', 'email_status_not_applied')).toBe(true);
    expect(defaultAlertEnabled('test', 'email_status_not_applied')).toBe(false);
  });
  it('the provider picks the kind: resend → email status, everything else → payment', () => {
    expect(stepRuleIncidentKind('resend')).toBe('email_status_not_applied');
    for (const p of ['stripe', 'github', 'custom:acme', 'Resend', '']) expect(stepRuleIncidentKind(p)).toBe('payment_not_applied');
  });
  it('starter: delivered and bounced only; complained, delayed, sent have none', () => {
    expect(starterStepsFor('resend', 'email.delivered')).toEqual(['email_status_update']);
    expect(starterStepsFor('resend', 'email.bounced')).toEqual(['email_status_update']);
    for (const t of ['email.complained', 'email.delivery_delayed', 'email.sent', 'email.failed']) expect(starterStepsFor('resend', t)).toEqual([]);
    expect(starterStepsFor('stripe', 'email.delivered')).toEqual([]);
  });
  const base = { provider: 'resend', event_type: 'email.delivered', required_steps: 'email_status_update', missing_steps: 'email_status_update', reported_steps: 'none' };
  it('guidance: same missing-step guidance, evidence shown; a failed database step gets the database guidance', () => {
    expect(fixGuide({ kind: 'email_status_not_applied', evidence: base })).toMatchObject({ code: 'PROC_STEP_MISSING', generic: false });
    expect(classifyIncident({ kind: 'email_status_not_applied', evidence: { ...base, failed_step: 'email_status_update', step_code: 'db_error:42501' } }).code).toBe('PROC_DB_ERROR');
    expect(classifyIncident({ kind: 'email_status_not_applied', evidence: { ...base, failed_step: 'email_status_update', step_code: 'db_zero_rows' } }).code).toBe('PROC_DB_ZERO_ROWS');
    expect(classifyIncident({ kind: 'email_status_not_applied', evidence: {} }).code).toBe('PROC_STEP_MISSING');
  });
});
