// Web-standard only: no Buffer/process/fs/node:* (runs on Node, Deno, Vercel Node + Edge). Every helper here must not throw.
import { scrubText } from '@signal/shared/redact';

export const VERSION = '0.2.0';
export const ENV_PREFIX = 'SIGNAL';
export const KEY_RE = /^sig_(?:test|live)_[A-Za-z0-9_-]{43}$/;
export const PROVIDER_RE = /^(?:stripe|resend|github|custom:[a-z0-9][a-z0-9_-]{0,39})$/;
/** Environment-variable names `requireEnv` accepts (a copy of the server's pattern: a test pins both). */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
export const ENV_NAMES_MAX = 50;
export const URL_LABELS_MAX = 20;
const URL_LABEL_RE = /^[A-Za-z0-9_]{1,64}$/;
const HOST_RE = /^[a-z0-9.:-]{1,253}$/;
// A value without "://" is read only when it looks like a host name, so that a token passed by mistake is never sent as one.
const BARE_HOST_RE = /^(?:localhost|(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:[/?#].*)?$/i;

export interface UrlReport {
  label: string;
  host: string;
  scheme: 'http' | 'https' | 'other';
}

/** Host name and scheme of an address, or undefined when it cannot be read as one. Nothing else of the value leaves here. */
export function urlReport(label: string, value: unknown): UrlReport | undefined {
  if (!URL_LABEL_RE.test(label) || typeof value !== 'string') return undefined;
  const text = value.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (!withScheme && !BARE_HOST_RE.test(text)) return undefined;
  try {
    const u = new URL(withScheme ? text : `https://${text}`);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!HOST_RE.test(host)) return undefined;
    const scheme = !withScheme ? 'other' : u.protocol === 'https:' ? 'https' : u.protocol === 'http:' ? 'http' : 'other';
    return { label, host, scheme };
  } catch {
    return undefined; // not an address: reported as nothing, the caller is warned
  }
}
export const LIMITS = { maxSteps: 20, maxCalls: 50, maxErrorMessage: 500, maxMs: 3_600_000, maxBatch: 25, maxBodyBytes: 60_000 } as const;

interface Globals {
  document?: unknown;
  Deno?: unknown;
  Bun?: unknown;
  EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } | string;
  process?: { versions?: { node?: string } };
  navigator?: { userAgent?: string };
  crypto?: { randomUUID?: () => string; getRandomValues?: <T extends ArrayBufferView>(a: T) => T };
  addEventListener?: (type: string, fn: (ev: unknown) => void) => void;
  console?: { warn?: (...a: unknown[]) => void };
}
export const g = globalThis as unknown as Globals;

export function detectRuntime(): string {
  try {
    if (g.Deno !== undefined) return 'deno';
    if (g.Bun !== undefined) return 'bun';
    if (g.EdgeRuntime !== undefined) return 'edge';
    if (g.navigator?.userAgent?.startsWith('Cloudflare-Workers') === true) return 'workerd';
    if (g.process?.versions?.node !== undefined) return 'node';
  } catch {
    // property access on exotic globals: fall through
  }
  return 'unknown';
}

export const isBrowser = (): boolean => g.document !== undefined;

export function uuid(): string {
  try {
    const c = g.crypto;
    if (c?.randomUUID) return c.randomUUID();
    if (c?.getRandomValues) {
      const b = c.getRandomValues(new Uint8Array(16));
      b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
      b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    }
  } catch {
    // fall back below
  }
  // Last resort (no WebCrypto at all): uniqueness, not secrecy, is all an id needs here.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === 'x' ? r : (r & 3) | 8).toString(16);
  });
}

/** Lowercase slug matching the server pattern `[a-z0-9_.:-]{1,max}`. */
export function slug(input: unknown, max: number, fallback = 'unnamed'): string {
  if (typeof input !== 'string') return fallback;
  const s = input.slice(0, max * 2).toLowerCase().replace(/[^a-z0-9_.:-]/g, '_').slice(0, max);
  return s === '' ? fallback : s;
}

const ID_RE = /^[A-Za-z0-9_\-:.]{1,100}$/;
/** Identifier from untrusted provider data: exact server pattern or dropped. */
export function safeId(v: unknown, max = 100): string | undefined {
  return typeof v === 'string' && v.length <= max && ID_RE.test(v) ? v : undefined;
}
export const safeSeconds = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4_102_444_800 ? v : undefined);
const TYPE_RE = /^[a-z0-9_.:-]{1,100}$/;
export const safeType = (v: unknown, max = 100): string | undefined => (typeof v === 'string' && v.length <= max && TYPE_RE.test(v) ? v : undefined);

export interface DbJudgement {
  ok: boolean;
  /** Rows the result shows, when it shows any. Undefined = the result carries no row information. */
  rows?: number;
  /** `db_error[:<pg code>]` | `db_zero_rows`. Never any error text: details/hint can hold row data (I3). */
  code?: string;
}

/**
 * Duck-typed Supabase / PostgREST result `{ data, error, count, status }`. Reads ONLY: error (present?, its `code`), data
 * (array length / present), count. Never reads or keeps message, details or hint. undefined = not a result shape.
 * Writes return no rows unless `.select()` or a `count` option was used, so "no row info" is unknown, not a failure.
 */
export function judgeDbResult(result: unknown, expectRows: number | undefined): DbJudgement | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const r = result as { data?: unknown; error?: unknown; count?: unknown };
  if (!('data' in r || 'error' in r || 'count' in r)) return undefined;
  if (r.error !== null && r.error !== undefined) {
    const raw = typeof r.error === 'object' ? (r.error as { code?: unknown }).code : undefined;
    const pg = typeof raw === 'string' && raw.trim() !== '' ? slug(raw.trim(), 40) : undefined;
    return { ok: false, code: pg === undefined ? 'db_error' : `db_error:${pg}` };
  }
  let rows: number | undefined;
  if (Array.isArray(r.data)) rows = r.data.length;
  else if (r.data !== null && r.data !== undefined) rows = 1;
  else if (typeof r.count === 'number' && Number.isInteger(r.count) && r.count >= 0) rows = r.count;
  if (rows !== undefined) rows = Math.min(rows, 2_147_483_647);
  if (rows === undefined) return { ok: true };
  if (expectRows !== undefined && rows < expectRows) return { ok: false, rows, code: 'db_zero_rows' };
  return { ok: true, rows };
}

export function clampMs(n: number): number {
  return Number.isFinite(n) ? Math.round(Math.max(0, Math.min(LIMITS.maxMs, n))) : 0;
}

export interface ErrorInfo {
  code?: string;
  class: string;
  message: string;
}

/** Any thrown value → safe, scrubbed summary. Throwing getters / hostile toString cannot escape. */
export function errorInfo(err: unknown): ErrorInfo {
  let cls = 'NonError';
  let code: string | undefined;
  let raw: string;
  try {
    if (typeof err === 'object' && err !== null) {
      const o = err as { name?: unknown; message?: unknown; code?: unknown };
      if (typeof o.message === 'string' || err instanceof Error) {
        cls = typeof o.name === 'string' && /^[A-Za-z0-9_.]{1,64}$/.test(o.name) ? o.name : 'Error';
        raw = typeof o.message === 'string' ? o.message : '';
      } else {
        raw = JSON.stringify(err);
      }
      if (typeof o.code === 'string') {
        const c = slug(o.code, 64, '');
        if (c !== '') code = c;
      }
    } else {
      raw = typeof err === 'string' ? err : typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint' ? String(err) : typeof err;
    }
  } catch {
    raw = '[unprintable]'; // throwing getter / circular / BigInt in a thrown object
  }
  const info: ErrorInfo = { class: cls, message: scrubText(raw, LIMITS.maxErrorMessage) };
  if (code !== undefined) info.code = code;
  return info;
}

export const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function';

export function hostOf(input: string | URL | Request): string | undefined {
  try {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const h = new URL(u).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return /^[a-z0-9.:-]{1,253}$/.test(h) && !h.includes(':') ? h : undefined; // IPv6 literals are not reported
  } catch {
    return undefined;
  }
}

export function contentClass(contentType: string | null): 'json' | 'text' | 'html' | 'binary' | 'other' | undefined {
  if (contentType === null) return undefined;
  const t = contentType.toLowerCase();
  if (t.includes('json')) return 'json';
  if (t.includes('html')) return 'html';
  if (t.startsWith('text/')) return 'text';
  if (t.startsWith('application/octet-stream') || t.startsWith('image/') || t.startsWith('audio/') || t.startsWith('video/')) return 'binary';
  return 'other';
}

export function retryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (header === null) return undefined;
  const t = header.trim();
  if (/^\d{1,9}$/.test(t)) return Number(t) * 1000;
  const d = Date.parse(t);
  return Number.isNaN(d) ? undefined : Math.max(0, d - nowMs);
}
