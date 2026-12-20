import { z } from 'zod';
import { CORS_ERROR_CODES } from './cors';
import { scrubText } from './redact';

// API health monitor vocabulary (P1.7), defined once. Used by db (stores), api (validates) and worker (runs).

/** Result class of ONE check. internal_error = OUR fault (resolver/DB/internal): never alerts a customer (I11). */
export const CHECK_CLASSES = ['pass', 'fail', 'blocked_target', 'internal_error'] as const;
export type CheckClass = (typeof CHECK_CLASSES)[number];

/** Coarse fetch outcomes (safeFetch output). Never resolver/internal text. */
export const FETCH_ERROR_CODES = ['blocked_target', 'dns_fail', 'connect_fail', 'tls_fail', 'timeout', 'too_large', 'too_many_redirects', 'bad_json'] as const;
export type FetchErrorCode = (typeof FETCH_ERROR_CODES)[number];

/** Stored `error_code` of a check: fetch codes + judgement codes + our own. */
export const CHECK_ERROR_CODES = [
  ...FETCH_ERROR_CODES, 'status_mismatch', 'assertion_failed', 'slow', 'dns_unavailable', 'target_busy', 'internal_error', ...CORS_ERROR_CODES,
] as const;
export type CheckErrorCode = (typeof CHECK_ERROR_CODES)[number];

/** `endpoint_probe` (P2.6) = one GET at the declared webhook URL for the diagnosis. Never alerts, never a monitor_down incident. */
export const MONITOR_KINDS = ['http', 'endpoint_probe', 'cors_check'] as const;
export type MonitorKind = (typeof MONITOR_KINDS)[number];

export const MONITOR_STATES = ['unknown', 'up', 'down'] as const;
export type MonitorState = (typeof MONITOR_STATES)[number];

export const MONITOR_LIMITS = {
  nameMax: 80,
  urlMax: 2048,
  assertionsMax: 10,
  expectedMax: 10,
  pathMax: 200,
  pathDepthMax: 8,
  valueMax: 256,
  actualMax: 200,
  thresholdMax: 10,
  latencyMax: 120_000,
  bodyCapBytes: 262_144,
} as const;

// ---- assertions ------------------------------------------------------------------------------------------

export const ASSERT_OPS = ['eq', 'neq', 'exists', 'absent', 'gt', 'gte', 'lt', 'lte', 'contains', 'type'] as const;
export type AssertOp = (typeof ASSERT_OPS)[number];
export const VALUE_TYPES = ['string', 'number', 'boolean', 'null', 'array', 'object'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];
export type Scalar = string | number | boolean | null;

export interface Assertion {
  path: string;
  op: AssertOp;
  value?: Scalar | undefined;
}

export type PathToken = { key: string } | { index: number };

const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** `a.b[0].c` / `[0].id` → tokens. Strict grammar, depth ≤ 8, own keys only (no prototype names). null = invalid. */
export function parsePath(path: string): PathToken[] | null {
  if (path.length === 0 || path.length > MONITOR_LIMITS.pathMax) return null;
  const tokens: PathToken[] = [];
  let i = 0;
  let expectKey = true;
  while (i < path.length) {
    if (path[i] === '[') {
      const end = path.indexOf(']', i);
      if (end < 0) return null;
      const n = path.slice(i + 1, end);
      if (!/^(0|[1-9]\d{0,5})$/.test(n)) return null;
      tokens.push({ index: Number(n) });
      i = end + 1;
      expectKey = false;
      if (i < path.length && path[i] !== '[' && path[i] !== '.') return null;
      if (path[i] === '.') {
        i++;
        expectKey = true;
        if (i >= path.length) return null;
      }
    } else {
      if (!expectKey) return null;
      let end = i;
      while (end < path.length && path[end] !== '.' && path[end] !== '[') end++;
      const key = path.slice(i, end);
      if (!KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) return null;
      tokens.push({ key });
      i = end;
      if (path[i] === '.') {
        i++;
        expectKey = true;
        if (i >= path.length) return null;
      } else {
        expectKey = false;
      }
    }
    if (tokens.length > MONITOR_LIMITS.pathDepthMax) return null;
  }
  return tokens.length > 0 ? tokens : null;
}

const scalar = z.union([z.string().max(MONITOR_LIMITS.valueMax), z.number(), z.boolean(), z.null()]);

export const assertionSchema = z.object({
  path: z.string().max(MONITOR_LIMITS.pathMax),
  op: z.enum(ASSERT_OPS),
  value: scalar.optional(),
}).strict().superRefine((a, ctx) => {
  if (parsePath(a.path) === null) ctx.addIssue({ code: 'custom', path: ['path'], message: 'invalid path' });
  const v = a.value;
  if (a.op === 'exists' || a.op === 'absent') {
    if (v !== undefined) ctx.addIssue({ code: 'custom', path: ['value'], message: 'no value for this op' });
  } else if (v === undefined) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'value required' });
  } else if (a.op === 'type') {
    if (typeof v !== 'string' || !(VALUE_TYPES as readonly string[]).includes(v)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'unknown type' });
  } else if (a.op === 'gt' || a.op === 'gte' || a.op === 'lt' || a.op === 'lte') {
    if (typeof v !== 'number') ctx.addIssue({ code: 'custom', path: ['value'], message: 'number required' });
  } else if (a.op === 'contains' && v === null) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'scalar required' });
  }
});

export const assertionsSchema = z.array(assertionSchema).max(MONITOR_LIMITS.assertionsMax);

export interface AssertionResult {
  /** Index into the monitor's assertions. */
  i: number;
  ok: boolean;
  /** Failed only: observed value, scrubbed, ≤200 chars. UNTRUSTED (customer data): render as text only. */
  actual?: string;
}

function typeOf(v: unknown): ValueType | 'undefined' {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  switch (typeof v) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'object': return 'object';
    default: return 'undefined';
  }
}

type Found = { found: true; value: unknown } | { found: false };

/** Own resolver: own properties only, array indexes in range. No eval, no regex, no external JSONPath lib. */
export function resolvePath(root: unknown, tokens: readonly PathToken[]): Found {
  let cur: unknown = root;
  for (const t of tokens) {
    if ('index' in t) {
      if (!Array.isArray(cur) || t.index >= cur.length) return { found: false };
      cur = cur[t.index] as unknown;
    } else {
      if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, t.key)) return { found: false };
      cur = (cur as Record<string, unknown>)[t.key];
    }
  }
  return { found: true, value: cur };
}

function describe(v: unknown): string {
  switch (typeOf(v)) {
    case 'array': return `[array(${(v as unknown[]).length})]`;
    case 'object': return '[object]';
    case 'string': return scrubText(v as string, MONITOR_LIMITS.actualMax);
    default: return scrubText(String(v), MONITOR_LIMITS.actualMax);
  }
}

function holds(a: Assertion, r: Found): boolean {
  if (a.op === 'absent') return !r.found;
  if (!r.found) return false; // every other op needs the value to exist
  const v = r.value;
  const want = a.value;
  switch (a.op) {
    case 'exists': return true;
    case 'eq': return v === want;
    case 'neq': return v !== want;
    case 'type': return typeOf(v) === want;
    case 'gt': return typeof v === 'number' && typeof want === 'number' && v > want;
    case 'gte': return typeof v === 'number' && typeof want === 'number' && v >= want;
    case 'lt': return typeof v === 'number' && typeof want === 'number' && v < want;
    case 'lte': return typeof v === 'number' && typeof want === 'number' && v <= want;
    case 'contains':
      if (typeof v === 'string') return typeof want === 'string' && v.includes(want);
      return Array.isArray(v) && (v as unknown[]).some((x) => x === want);
    default: return false;
  }
}

/** Evaluate all assertions against parsed JSON. Pure; a malformed assertion (should not exist) fails closed. */
export function evaluateAssertions(json: unknown, assertions: readonly Assertion[]): AssertionResult[] {
  return assertions.map((a, i) => {
    const tokens = parsePath(a.path);
    if (tokens === null) return { i, ok: false };
    const r = resolvePath(json, tokens);
    if (holds(a, r)) return { i, ok: true };
    return r.found ? { i, ok: false, actual: describe(r.value) } : { i, ok: false, actual: '[missing]' };
  });
}

// ---- expected status -------------------------------------------------------------------------------------

export interface StatusRange {
  from: number;
  to: number;
}

const status = z.number().int().min(100).max(599);
/** Input form: `200` or `[200, 299]`. Normalized to ranges. */
export const expectedStatusSchema = z.array(z.union([status, z.tuple([status, status])])).min(1).max(MONITOR_LIMITS.expectedMax)
  .transform((items): StatusRange[] => items.map((x) => (typeof x === 'number' ? { from: x, to: x } : { from: Math.min(x[0], x[1]), to: Math.max(x[0], x[1]) })));

export const DEFAULT_EXPECTED_STATUS: readonly StatusRange[] = [{ from: 200, to: 299 }];

export const statusMatches = (code: number, ranges: readonly StatusRange[]): boolean => ranges.some((r) => code >= r.from && code <= r.to);

// ---- state machine -----------------------------------------------------------------------------------------

export interface MonitorProgress {
  state: MonitorState;
  failStreak: number;
  passStreak: number;
}

const STREAK_CAP = 1000;

/**
 * One check result → next state. pass/fail move the streaks; blocked_target and internal_error move NOTHING
 * (the target was not judged: not our claim to make, I11). unknown|up → down at `fail` consecutive fails;
 * unknown|down → up at `recover` consecutive passes. Pure; the DB applies it under a row lock.
 */
export function advanceMonitor(
  p: MonitorProgress, cls: CheckClass, th: { fail: number; recover: number },
): MonitorProgress & { transition: 'up' | 'down' | null } {
  if (cls === 'pass') {
    const passStreak = Math.min(p.passStreak + 1, STREAK_CAP);
    const up = p.state !== 'up' && passStreak >= th.recover;
    return { state: up ? 'up' : p.state, failStreak: 0, passStreak, transition: up ? 'up' : null };
  }
  if (cls === 'fail') {
    const failStreak = Math.min(p.failStreak + 1, STREAK_CAP);
    const down = p.state !== 'down' && failStreak >= th.fail;
    return { state: down ? 'down' : p.state, failStreak, passStreak: 0, transition: down ? 'down' : null };
  }
  return { ...p, transition: null };
}
