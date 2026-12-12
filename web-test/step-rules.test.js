import { describe, expect, it } from 'vitest';
import { createApi } from '../src/lib/api-client';
import { STEP_RULE_EVENT_TYPE_RE, STEP_RULE_STEP_RE } from '../packages/shared/src/step-rules';
import { EMPTY_RULE, EVENT_TYPE_RE, parseStepNames, ruleBodyOf, ruleText, STEP_RE, STEP_RULE_PROVIDERS, toggledBody } from '../src/lib/stepRuleForm';

const form = (over = {}) => ({ ...EMPTY_RULE, eventType: 'invoice.paid', steps: 'apply_payment', ...over });

describe('step rule form', () => {
  it('turns text into the API shape (names split on commas, spaces and new lines; repeats dropped)', () => {
    expect(ruleBodyOf(form({ steps: 'apply_payment,  record_invoice\napply_payment', anyOf: 'grant_access no_action' }))).toEqual({
      provider: 'stripe', eventType: 'invoice.paid', steps: ['apply_payment', 'record_invoice'], anyOf: ['grant_access', 'no_action'], enabled: true,
    });
    expect(ruleBodyOf(form({ eventType: ' customer.subscription.* ', steps: '', anyOf: 'sync_subscription' })).eventType).toBe('customer.subscription.*');
  });

  it.each([
    ['nothing required', { steps: '', anyOf: '' }, /at least one/i],
    ['upper-case name', { steps: 'ApplyPayment' }, /not a step name/],
    ['name with a semicolon', { steps: 'a;b' }, /not a step name/],
    ['name over 64 characters', { steps: 'x'.repeat(65) }, /not a step name/],
    ['11 names', { steps: Array.from({ length: 11 }, (_, i) => `s${i}`).join(',') }, /at most 10/],
    ['event type with a space', { eventType: 'a b' }, /Event type/],
    ['wildcard in the middle', { eventType: 'a.*.b' }, /Event type/],
    ['bare wildcard', { eventType: '*' }, /Event type/],
    ['empty event type', { eventType: '  ' }, /Event type/],
  ])('refuses %s with a plain message', (_name, over, message) => {
    expect(() => ruleBodyOf(form(over))).toThrow(message);
  });

  it('the long bad name in a message is cut, never echoed whole', () => {
    expect(() => parseStepNames('Z'.repeat(500), 'Required steps')).toThrow(/^.{0,160}$/);
  });

  it('uses the same patterns as the server (a copy that drifts would accept what the server refuses)', () => {
    expect(STEP_RE.source).toBe(STEP_RULE_STEP_RE.source);
    expect(EVENT_TYPE_RE.source).toBe(STEP_RULE_EVENT_TYPE_RE.source);
    for (const step of ['a', 'x.y:z-1', 'a'.repeat(64)]) expect(() => parseStepNames(step, 's')).not.toThrow();
    for (const step of ['A', 'a;b', 'a'.repeat(65)]) expect(() => parseStepNames(step, 's')).toThrow();
  });

  it('only sources the server accepts are offered', () => {
    expect(STEP_RULE_PROVIDERS.map(([value]) => value)).toEqual(['stripe', 'resend', 'github']);
  });

  it('toggle sends the rule back unchanged except enabled, and never sends fields the server forbids', () => {
    const rule = { id: 'r1', env: 'test', provider: 'stripe', eventType: 'invoice.paid', steps: ['a'], anyOf: ['b'], enabled: true, source: 'auto', createdAt: 'x', updatedAt: 'y' };
    expect(toggledBody(rule)).toEqual({ provider: 'stripe', eventType: 'invoice.paid', steps: ['a'], anyOf: ['b'], enabled: false });
    expect(toggledBody({ ...rule, enabled: false }).enabled).toBe(true);
  });

  it('ruleText is a plain sentence; hostile names stay text', () => {
    expect(ruleText({ steps: ['a', 'b'], anyOf: [] })).toBe('must report: a, b');
    expect(ruleText({ steps: ['a'], anyOf: ['x', 'y'] })).toBe('must report: a · and at least one of: x, y');
    expect(ruleText({ steps: ['<img src=x onerror=alert(1)>'], anyOf: [] })).toBe('must report: <img src=x onerror=alert(1)>');
  });
});

describe('step rule API calls (generated client)', () => {
  const calls = [];
  const api = createApi(async (method, path, init) => { calls.push({ method, path, init }); return {}; });
  it('list, put and delete hit the documented paths with encoded ids', async () => {
    await api.listStepRules({ projectId: 'p/1', env: 'test' });
    await api.putStepRule({ projectId: 'p1', env: 'live', body: { provider: 'stripe', eventType: 'a.b', steps: ['s'] } });
    await api.deleteStepRule({ projectId: 'p1', ruleId: 'r/../x' });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      'GET /v1/projects/p%2F1/environments/test/step-rules',
      'POST /v1/projects/p1/environments/live/step-rules',
      'DELETE /v1/projects/p1/step-rules/r%2F..%2Fx',
    ]);
    expect(calls[1].init.body).toMatchObject({ eventType: 'a.b' });
  });
});
