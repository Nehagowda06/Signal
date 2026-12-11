import { randomUUID } from 'node:crypto';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey, type JWK, type JWTVerifyGetKey } from 'jose';
import type { FakeClock } from '@signal/shared/testing';

export const ISSUER = 'http://localhost:54321/auth/v1';
export const AUDIENCE = 'authenticated';
export const KID = 'test-key-1';

export interface Keys {
  privateKey: CryptoKey;
  publicJwk: JWK;
  resolver: JWTVerifyGetKey;
}

export async function makeKeys(kid = KID): Promise<Keys> {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
  return { privateKey, publicJwk, resolver: createLocalJWKSet({ keys: [publicJwk] }) };
}

export interface SignOpts {
  key: CryptoKey;
  kid?: string;
  alg?: string;
  issuer?: string;
  audience?: string | string[];
  /** seconds relative to clock.now() */
  exp?: number;
  nbf?: number;
  claims?: Record<string, unknown>;
  omit?: ('sub' | 'exp')[];
}

export async function sign(clock: FakeClock, o: SignOpts): Promise<string> {
  const nowS = Math.floor(clock.now().getTime() / 1000);
  const claims: Record<string, unknown> = { role: 'authenticated', email: 'user@example.com', ...o.claims };
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: o.alg ?? 'ES256', kid: o.kid ?? KID })
    .setIssuedAt(nowS)
    .setIssuer(o.issuer ?? ISSUER)
    .setAudience(o.audience ?? AUDIENCE);
  if (!o.omit?.includes('sub')) jwt.setSubject((claims.sub as string | undefined) ?? randomUUID());
  if (!o.omit?.includes('exp')) jwt.setExpirationTime(nowS + (o.exp ?? 3600));
  if (o.nbf !== undefined) jwt.setNotBefore(nowS + o.nbf);
  return jwt.sign(o.key);
}
