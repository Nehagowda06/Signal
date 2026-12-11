import { describe, expect, it } from 'vitest';
import { incompleteDeadlineMs, PROVIDER_POLICIES, providerTimeoutMs, type DeadlineSettings } from '../src';

const S: DeadlineSettings = { incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000 };

describe('provider policy table (numbers only from docs, never guessed)', () => {
  it('documented timeouts: github 10 s, resend (via Svix) 30 s; stripe has NO documented number → null', () => {
    expect(providerTimeoutMs('github')).toBe(10_000);
    expect(providerTimeoutMs('resend')).toBe(30_000);
    expect(providerTimeoutMs('stripe')).toBeNull();
  });

  it('custom/unknown providers → null (also prototype-ish names)', () => {
    for (const p of ['custom:acme', 'nope', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(providerTimeoutMs(p)).toBeNull();
  });

  it('every entry names its source + verification date', () => {
    for (const p of Object.values(PROVIDER_POLICIES)) {
      expect(p.source).toMatch(/^https:\/\//);
      expect(p.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('incomplete deadline = documented timeout × multiplier + grace; undocumented → labeled default + grace', () => {
    expect(incompleteDeadlineMs('github', S)).toBe(90_000);
    expect(incompleteDeadlineMs('resend', S)).toBe(150_000);
    expect(incompleteDeadlineMs('stripe', S)).toBe(360_000);
    expect(incompleteDeadlineMs('custom:x', S)).toBe(360_000);
    expect(incompleteDeadlineMs('github', { ...S, incompleteTimeoutMultiplier: 1, incompleteGraceMs: 0 })).toBe(10_000);
  });
});
