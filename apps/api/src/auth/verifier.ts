import { PermanentError, TransientError, type Clock } from '@signal/shared';
import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export interface VerifiedUser {
  id: string;
  email: string | null;
}

export interface VerifierOptions {
  issuer: string;
  audience: string;
  clockSkewSeconds: number;
  /** Key resolver: remote JWKS in prod, local set in tests. */
  keys: JWTVerifyGetKey;
  clock: Clock;
}

// Asymmetric only: HS* (shared secret) and `none` can never verify here → no alg-confusion.
const ALLOWED_ALGS = ['ES256', 'RS256'];

// Scope: Supabase user access token. Rejects anon-key / service_role / anonymous-sign-in tokens.
const claimsSchema = z.object({
  sub: z.uuid(),
  role: z.literal('authenticated'),
  email: z.string().min(1).max(320).optional(),
  is_anonymous: z.boolean().optional(),
});

const invalid = (cause?: unknown): PermanentError => new PermanentError('unauthenticated', { cause });

/**
 * Returns verifier: token → user. Checks sig (JWKS), alg allowlist, iss, aud, exp/nbf (+skew), claim scope.
 * Invalid/expired/mis-scoped → PermanentError('unauthenticated') (same client body for all).
 * JWKS unreachable/timeout → TransientError('auth_unavailable') — fails CLOSED, never allows.
 */
export function createTokenVerifier(opts: VerifierOptions): (token: string) => Promise<VerifiedUser> {
  return async (token) => {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, opts.keys, {
        issuer: opts.issuer,
        audience: opts.audience,
        algorithms: ALLOWED_ALGS,
        clockTolerance: opts.clockSkewSeconds,
        currentDate: opts.clock.now(),
        requiredClaims: ['sub', 'exp', 'iss', 'aud'],
      }));
    } catch (err) {
      throw classify(err);
    }
    const claims = claimsSchema.safeParse(payload);
    if (!claims.success || claims.data.is_anonymous === true) throw invalid();
    return { id: claims.data.sub.toLowerCase(), email: claims.data.email ?? null };
  };
}

function classify(err: unknown): PermanentError | TransientError {
  if (err instanceof errors.JWKSTimeout) return new TransientError('auth_unavailable', { cause: err });
  // JOSEError subclasses with a specific code = the token is bad. ERR_JOSE_GENERIC = JWKS fetch failure.
  if (err instanceof errors.JOSEError && err.code !== 'ERR_JOSE_GENERIC') return invalid(err);
  return new TransientError('auth_unavailable', { cause: err });
}
