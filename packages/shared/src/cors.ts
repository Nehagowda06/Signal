import { z } from 'zod';
import { scrubText } from './redact';

// P3.6 CORS check: what the browser would be told when a page on one of YOUR origins calls your API. Pure. It is a
// synthetic check from Signal's server: a real browser may differ (cached preflight, cookies, Vary).

export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type CorsMethod = (typeof CORS_METHODS)[number];
export const CORS_LIMITS = { originsMax: 3, headersMax: 10, originMax: 200, valueMax: 512 } as const;

/** `scheme://host[:port]` and nothing else, written exactly as a browser sends it. */
export function isOrigin(value: string): boolean {
  if (value.length === 0 || value.length > CORS_LIMITS.originMax) return false;
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === value;
  } catch {
    return false;
  }
}

export const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;

export const corsSpecSchema = z.object({
  origins: z.array(z.string().refine(isOrigin)).min(1).max(CORS_LIMITS.originsMax),
  method: z.enum(CORS_METHODS),
  headers: z.array(z.string().regex(HEADER_NAME_RE)).max(CORS_LIMITS.headersMax),
  /** True when the page sends cookies or other credentials with the request. */
  credentials: z.boolean(),
}).strict();
export type CorsSpec = z.infer<typeof corsSpecSchema>;

export const CORS_ERROR_CODES = [
  'cors_preflight_failed', 'cors_no_allow_origin', 'cors_origin_mismatch', 'cors_wildcard_credentials', 'cors_no_credentials', 'cors_method', 'cors_header',
] as const;
export type CorsErrorCode = (typeof CORS_ERROR_CODES)[number];

/** The only response headers a CORS check keeps. */
export interface CorsHeaders {
  allowOrigin: string | null;
  allowCredentials: string | null;
  allowMethods: string | null;
  allowHeaders: string | null;
}

const list = (value: string | null): string[] => (value ?? '').split(',').map((v) => v.trim().toLowerCase()).filter((v) => v !== '');
// Methods a browser allows without being listed (Fetch standard: CORS-safelisted methods).
const SAFELISTED = new Set(['get', 'head', 'post']);

function originError(h: CorsHeaders, origin: string, credentials: boolean): CorsErrorCode | null {
  const allow = h.allowOrigin?.trim() ?? '';
  if (allow === '') return 'cors_no_allow_origin';
  if (allow === '*') return credentials ? 'cors_wildcard_credentials' : null;
  if (allow !== origin) return 'cors_origin_mismatch';
  return credentials && h.allowCredentials?.trim() !== 'true' ? 'cors_no_credentials' : null;
}

// Headers a browser sends without asking first. content-type is left out on purpose: JSON needs a preflight.
const NO_PREFLIGHT = new Set(['accept', 'accept-language', 'content-language']);

/** Would a browser send OPTIONS first? Only a plain GET is judged without one (we never send POST). */
export const needsPreflight = (spec: CorsSpec): boolean => spec.method !== 'GET' || spec.headers.some((name) => !NO_PREFLIGHT.has(name.toLowerCase()));

/** Preflight answer (OPTIONS) for one origin → first problem, or null. */
export function preflightError(spec: CorsSpec, origin: string, status: number, h: CorsHeaders): CorsErrorCode | null {
  if (status < 200 || status > 299) return 'cors_preflight_failed';
  const bad = originError(h, origin, spec.credentials);
  if (bad !== null) return bad;
  const methods = list(h.allowMethods);
  const method = spec.method.toLowerCase();
  if (!SAFELISTED.has(method) && !methods.includes(method) && !(methods.includes('*') && !spec.credentials)) return 'cors_method';
  const allowed = list(h.allowHeaders);
  // `*` does not count with credentials, and never covers Authorization.
  const covers = (name: string): boolean => allowed.includes(name) || (allowed.includes('*') && !spec.credentials && name !== 'authorization');
  return spec.headers.every((name) => covers(name.toLowerCase())) ? null : 'cors_header';
}

/** The real answer (GET) must allow the origin as well. */
export const responseError = (spec: CorsSpec, origin: string, h: CorsHeaders): CorsErrorCode | null => originError(h, origin, spec.credentials);

/** What to show for one failed origin: the header the server sent back, scrubbed. UNTRUSTED. */
export const receivedOrigin = (h: CorsHeaders): string => (h.allowOrigin === null ? 'no Access-Control-Allow-Origin header' : scrubText(h.allowOrigin, 200));
