import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey, parseApiKey } from '../src';

describe('api key', () => {
  it('generates parseable, unique keys with env + safe prefix', () => {
    const a = generateApiKey('test');
    const b = generateApiKey('live');
    expect(parseApiKey(a.raw)).toEqual({ env: 'test' });
    expect(parseApiKey(b.raw)).toEqual({ env: 'live' });
    expect(a.raw).toMatch(/^sig_test_[A-Za-z0-9_-]{43}$/);
    expect(a.raw).not.toBe(generateApiKey('test').raw);
    expect(a.prefix).toBe(a.raw.slice(0, 13));
    expect(a.prefix.length).toBeLessThan(a.raw.length / 2);
  });

  it.each(['', 'sig_test_short', 'sig_prod_' + 'a'.repeat(43), 'xxx_test_' + 'a'.repeat(43), 'sig_test_' + 'a'.repeat(44), 'sig_test_' + '!'.repeat(43), ' sig_test_' + 'a'.repeat(43)])(
    'rejects malformed %#',
    (raw) => {
      expect(parseApiKey(raw)).toBeNull();
    },
  );

  it('hash is SHA-256 (known vector) and deterministic', async () => {
    const h = await hashApiKey('abc');
    expect(Buffer.from(h).toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await hashApiKey('abc')).toEqual(h);
  });
});
