import { describe, expect, it } from 'vitest';
import { scrubText } from '../src';

// Fake, credential-shaped canaries joined at runtime: repo secret scanning must never see a literal.
const canaries: [string, string][] = [
  ['bearer', 'failed: Bearer abc123.DEF_456-xyz'],
  ['stripe live key', `bad key ${['sk', 'live', '51Nabcdef0123456789'].join('_')}`],
  ['restricted key', ['rk', 'test', 'abcdefghijklmnop12345'].join('_')],
  ['webhook secret', ['whsec', 'MfKQ9r8GKYqrTwjFZzdeadbeefcafe'].join('_')],
  ['our key', ['sig', 'test', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc'].join('_')],
  ['jwt', `token ${['eyJhbGciOiJFUzI1NiJ9', 'eyJzdWIiOiIxMjMifQ', 'c2lnbmF0dXJl'].join('.')} rejected`],
  ['postgres url', 'connect postgres://user:p4ss@db.example.com:5432/app failed'],
  ['mongodb url', 'mongodb+srv://u:pw@cluster0.mongodb.net/db'],
  ['url creds', 'GET https://admin:hunter2@internal.example.com/x'],
  ['email', 'user alice.smith+tag@example.co.uk not found'],
  ['card', 'card 4242 4242 4242 4242 declined'],
  ['card dashes', 'pan 4111-1111-1111-1111'],
  ['hex', 'hash 0123456789abcdef0123456789abcdef0123'],
  ['base64 blob', 'blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5'],
  ['github', ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')],
  ['resend', ['re', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('_')],
  ['aws', ['AKIA', 'ABCDEFGHIJKLMNOP'].join('')],
];

describe('scrubText', () => {
  it.each(canaries)('redacts %s', (_n, input) => {
    const out = scrubText(input, 500);
    for (const secret of ['abc123.DEF', '51Nabcdef', 'abcdefghijklmnop12345', 'MfKQ9r8', 'AbCdEfGhIjKl', 'c2lnbmF0dXJl', 'p4ss', 'pw@', 'hunter2', 'alice', '4242', '4111', '0123456789abcdef', 'QUJDREVG', 'ghp_abc', 're_AbC', 'AKIAABC']) {
      expect(out).not.toContain(secret);
    }
  });

  it('strips CR/LF/control/bidi/zero-width (log + header injection)', () => {
    const out = scrubText('a\r\nSet-Cookie: x\u0000b\u202Ec\u200Bd\u2028e', 500);
    expect(out).not.toMatch(/[\r\n\u202E\u200B\u2028]/);
    expect(out.includes(String.fromCharCode(0))).toBe(false);
    expect(out).toContain('a Set-Cookie: x b c d e');
  });

  it('truncates to max, boundary exact, empty ok', () => {
    expect(scrubText('ab '.repeat(200), 500)).toHaveLength(500);
    expect(scrubText('ab '.repeat(166) + 'ab', 500)).toHaveLength(500);
    expect(scrubText('', 500)).toBe('');
  });

  it('keeps ordinary diagnostic text', () => {
    expect(scrubText('TypeError: Cannot read properties of undefined (reading "id") at handler.ts:42', 500)).toContain('Cannot read properties of undefined');
  });

  it('linear time on hostile input (no ReDoS)', () => {
    const t = performance.now();
    scrubText('1 '.repeat(5000) + 'a'.repeat(5000), 500);
    scrubText('sk_live_' + 'a'.repeat(100_000), 500);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
