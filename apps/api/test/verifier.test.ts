import { randomUUID } from 'node:crypto';
import { AppError, TransientError } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { errors, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

const clock = new FakeClock('2026-06-01T12:00:00Z');
let keys: Keys;
let verify: (t: string) => Promise<{ id: string; email: string | null }>;
beforeAll(async () => {
  keys = await makeKeys();
  verify = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, keys: keys.resolver, clock });
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return (e as AppError).code;
  }
  return 'ACCEPTED';
}

describe('valid', () => {
  it('accepts user token; lowercases sub; email optional', async () => {
    const sub = randomUUID().toUpperCase();
    expect(await verify(await sign(clock, { key: keys.privateKey, claims: { sub } }))).toEqual({ id: sub.toLowerCase(), email: 'user@example.com' });
    const noEmail = await verify(await sign(clock, { key: keys.privateKey, claims: { email: undefined } }));
    expect(noEmail.email).toBeNull();
  });
});

describe('expiry / nbf boundaries (skew 30s)', () => {
  it('expired beyond skew rejected, within skew accepted', async () => {
    expect(await code(verify(await sign(clock, { key: keys.privateKey, exp: -31 })))).toBe('unauthenticated');
    expect(await code(verify(await sign(clock, { key: keys.privateKey, exp: -29 })))).toBe('ACCEPTED');
  });
  it('time moves: valid token expires with the fake clock', async () => {
    const c = new FakeClock('2026-06-01T12:00:00Z');
    const v = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 0, keys: keys.resolver, clock: c });
    const t = await sign(c, { key: keys.privateKey, exp: 60 });
    expect(await code(v(t))).toBe('ACCEPTED');
    c.advance(61_000);
    expect(await code(v(t))).toBe('unauthenticated');
  });
  it('not-yet-valid (nbf) rejected', async () => {
    expect(await code(verify(await sign(clock, { key: keys.privateKey, nbf: 120 })))).toBe('unauthenticated');
  });
});

describe('rejected tokens → unauthenticated', () => {
  const cases: [string, () => Promise<string>][] = [
    ['wrong issuer', () => sign(clock, { key: keys.privateKey, issuer: 'https://evil.example/auth/v1' })],
    ['wrong audience', () => sign(clock, { key: keys.privateKey, audience: 'other' })],
    ['unknown kid', () => sign(clock, { key: keys.privateKey, kid: 'nope' })],
    ['role anon', () => sign(clock, { key: keys.privateKey, claims: { role: 'anon' } })],
    ['role service_role', () => sign(clock, { key: keys.privateKey, claims: { role: 'service_role' } })],
    ['anonymous sign-in user', () => sign(clock, { key: keys.privateKey, claims: { is_anonymous: true } })],
    ['sub not uuid', () => sign(clock, { key: keys.privateKey, claims: { sub: 'admin' } })],
    ['missing sub', () => sign(clock, { key: keys.privateKey, omit: ['sub'] })],
    ['missing exp', () => sign(clock, { key: keys.privateKey, omit: ['exp'] })],
    ['garbage', () => Promise.resolve('not.a.jwt')],
    ['empty', () => Promise.resolve('')],
    ['API key shape', () => Promise.resolve('sig_test_AbCdEf0123456789')],
    ['alg none', () => Promise.resolve(`${b64({ alg: 'none', typ: 'JWT', kid: 'test-key-1' })}.${b64({ sub: randomUUID(), role: 'authenticated', iss: ISSUER, aud: AUDIENCE, exp: 4102444800 })}.`)],
  ];
  it.each(cases)('%s', async (_name, make) => {
    expect(await code(verify(await make()))).toBe('unauthenticated');
  });

  it('signed by a different key under the same kid', async () => {
    const other = await generateKeyPair('ES256');
    expect(await code(verify(await sign(clock, { key: other.privateKey })))).toBe('unauthenticated');
  });

  it('tampered payload', async () => {
    const [h, , s] = (await sign(clock, { key: keys.privateKey })).split('.');
    const forged = b64({ sub: randomUUID(), role: 'authenticated', iss: ISSUER, aud: AUDIENCE, exp: 4102444800 });
    expect(await code(verify(`${h}.${forged}.${s}`))).toBe('unauthenticated');
  });

  it('alg confusion: HS256 token keyed with public key bytes', async () => {
    const secret = new TextEncoder().encode(JSON.stringify(keys.publicJwk));
    const { SignJWT } = await import('jose');
    const t = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key-1' })
      .setSubject(randomUUID()).setIssuer(ISSUER).setAudience(AUDIENCE).setExpirationTime('1h').sign(secret);
    expect(await code(verify(t))).toBe('unauthenticated');
  });
});

describe('JWKS failure fails closed (transient, never accepts)', () => {
  const failing = (err: unknown): JWTVerifyGetKey => () => Promise.reject(err instanceof Error ? err : new Error('x'));
  it.each([
    ['timeout', new errors.JWKSTimeout()],
    ['network error', new TypeError('fetch failed')],
    ['bad http status', new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response')],
  ])('%s → auth_unavailable', async (_n, err) => {
    const v = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, keys: failing(err), clock });
    const t = await sign(clock, { key: keys.privateKey });
    await expect(v(t)).rejects.toBeInstanceOf(TransientError);
    expect(await code(v(t))).toBe('auth_unavailable');
  });
});

function b64(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
