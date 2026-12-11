import { describe, expect, it } from 'vitest';
import {
  ALERT_DEFAULT_LIVE_KINDS, constantTimeEqual, defaultAlertEnabled, INCIDENT_KINDS, isAlertableKind, newNonce, normalizeEmail, parseAlertToken,
  signMuteToken, signVerifyToken, verifyMuteToken,
} from '../src';

describe('normalizeEmail', () => {
  it.each([
    ['A@Example.COM', 'a@example.com'], ['  a.b+tag@sub.example.co.uk ', 'a.b+tag@sub.example.co.uk'], ["o'neil@example.com", "o'neil@example.com"],
  ])('accepts %s', (input, out) => {
    expect(normalizeEmail(input)).toBe(out);
  });

  it.each([
    'a@b.c\r\nBcc: x@y.zz', 'a@b.co\nx', 'a b@c.de', 'a,b@c.de', 'a;b@c.de', '<a@c.de>', '"a"@c.de', 'a@c', 'a@c..de', 'a@-c.de', '.a@c.de', 'a.@c.de',
    '@c.de', 'a@', 'nope', '', 'a@b.co\u0000', 'a@b.co‮', `${'a'.repeat(65)}@c.de`, `a@${'b'.repeat(250)}.com`, 'a@[127.0.0.1]', 'a@@c.de', 'ünï@example.com',
  ])('rejects %j', (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });
});

describe('signed tokens', () => {
  const secret = 'k'.repeat(40);
  const id = 'aaaa1111-2222-4333-8444-5555555555ab';

  it('verify token binds secret + id + nonce; mute token binds secret + id', async () => {
    const n = newNonce();
    expect(n).toMatch(/^[0-9a-f]{64}$/);
    const t = await signVerifyToken(secret, id, n);
    expect(t).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(await signVerifyToken(secret, id, n)).toBe(t); // deterministic
    expect(await signVerifyToken(secret, id, newNonce())).not.toBe(t);
    expect(await signVerifyToken('z'.repeat(40), id, n)).not.toBe(t);
    expect(await signVerifyToken(secret, 'bbbb9999-2222-4333-8444-5555555555ab', n)).not.toBe(t);
  });

  it('mute: verifies; tampered / wrong secret / verify-token-as-mute / garbage → null', async () => {
    const t = await signMuteToken(secret, id);
    expect(await verifyMuteToken(secret, t)).toBe(id);
    expect(await verifyMuteToken('z'.repeat(40), t)).toBeNull();
    expect(await verifyMuteToken(secret, `${t.slice(0, -1)}${t.endsWith('A') ? 'B' : 'A'}`)).toBeNull();
    expect(await verifyMuteToken(secret, await signVerifyToken(secret, id, newNonce()))).toBeNull(); // purposes are separated
    for (const junk of ['', 'x', `${id}.`, `${id}.${'A'.repeat(42)}`, `${id}.${'A'.repeat(44)}`, `${id}x.${'A'.repeat(43)}`, 'a'.repeat(500)]) expect(await verifyMuteToken(secret, junk)).toBeNull();
  });

  it('parseAlertToken checks shape only', () => {
    expect(parseAlertToken(`${id}.${'A'.repeat(43)}`)).toEqual({ recipientId: id, sig: 'A'.repeat(43) });
    expect(parseAlertToken(`${id.toUpperCase()}.${'A'.repeat(43)}`)).toBeNull();
    expect(parseAlertToken('nope')).toBeNull();
  });

  it('constantTimeEqual', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });
});

describe('alert defaults', () => {
  it('live ON for the spec list; test env always OFF; others OFF', () => {
    for (const k of ['failed', 'incomplete', 'double_processed', 'signature_invalid', 'unverified', 'env_mismatch'] as const) {
      expect(defaultAlertEnabled('live', k)).toBe(true);
      expect(defaultAlertEnabled('test', k)).toBe(false);
    }
    for (const k of INCIDENT_KINDS.filter((x) => !ALERT_DEFAULT_LIVE_KINDS.includes(x))) expect(defaultAlertEnabled('live', k)).toBe(false);
  });

  it('only vocabulary kinds are alertable (internal_error never reaches a customer)', () => {
    expect(INCIDENT_KINDS.every(isAlertableKind)).toBe(true);
    for (const k of ['internal_error', 'blocked_target', '', 'FAILED', '__proto__']) expect(isAlertableKind(k)).toBe(false);
  });
});
