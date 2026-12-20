import type { CheckOutcome, DueMonitor } from '@signal/db';
import { evaluateAssertions, needsPreflight, preflightError, receivedOrigin, responseError, statusMatches, type AssertionResult, type CorsErrorCode, type CorsSpec } from '@signal/shared';
import type { FetchFailure, SafeFetch } from './safe-fetch';

const fetchFailed = (r: { code: FetchFailure; status: number | null; ms: number }): CheckOutcome => {
  if (r.code === 'blocked_target') return { class: 'blocked_target', status: r.status, ms: r.ms, errorCode: 'blocked_target', bytes: null, assertions: [] };
  if (r.code === 'dns_unavailable') return { class: 'internal_error', status: null, ms: r.ms, errorCode: 'dns_unavailable', bytes: null, assertions: [] };
  return { class: 'fail', status: r.status, ms: r.ms, errorCode: r.code, bytes: null, assertions: [] };
};

/**
 * P3.6: for each declared origin, the preflight when a browser would send one, and (for GET) the real request. One result row per origin (`i` = its index,
 * `actual` = the Allow-Origin the server sent). The first problem is the check's error. Status is judged on the
 * preflight only (without one: on the real answer). A GET with no special headers is sent without a preflight, as a browser does,
 * so an API that answers OPTIONS with an error is not reported for calls that never ask it.
 */
async function runCorsCheck(m: DueMonitor, spec: CorsSpec, fetcher: SafeFetch): Promise<CheckOutcome> {
  const preflight = needsPreflight(spec);
  const results: AssertionResult[] = [];
  let first: { code: CorsErrorCode; status: number } | undefined;
  let status = 0;
  let ms = 0;
  for (const [i, origin] of spec.origins.entries()) {
    const ask = (method: 'GET' | 'OPTIONS') =>
      fetcher({ url: m.url, readBody: false, totalMs: m.timeoutMs, cors: { method, origin, requestMethod: spec.method, requestHeaders: spec.headers } });
    let headers = { allowOrigin: null, allowCredentials: null, allowMethods: null, allowHeaders: null } as NonNullable<Extract<Awaited<ReturnType<SafeFetch>>, { ok: true }>['cors']>;
    let code: CorsErrorCode | null = null;
    if (preflight) {
      const pre = await ask('OPTIONS');
      if (!pre.ok) return fetchFailed(pre);
      status = pre.status;
      ms = Math.max(ms, pre.ms);
      headers = pre.cors ?? headers;
      code = preflightError(spec, origin, pre.status, headers);
    }
    if (code === null && spec.method === 'GET') {
      const real = await ask('GET');
      if (!real.ok) return fetchFailed(real);
      if (!preflight) status = real.status;
      ms = Math.max(ms, real.ms);
      headers = real.cors ?? headers;
      code = responseError(spec, origin, headers);
    }
    results.push(code === null ? { i, ok: true } : { i, ok: false, actual: receivedOrigin(headers) });
    if (code !== null) first ??= { code, status };
  }
  const base = { ms, bytes: 0, assertions: results };
  return first === undefined ? { class: 'pass', status, errorCode: null, ...base } : { class: 'fail', status: first.status, errorCode: first.code, ...base };
}

/**
 * ONE check = one safeFetch + the judgement. Pure apart from the fetch. Result classes (I11):
 *  - blocked_target: the target is not ours to fetch (private/denied). Not judged, never an outage alert.
 *  - internal_error: OUR side (resolver down, busy). Never alerts a customer.
 *  - fail: the target answered wrongly / not at all (status, latency, assertion, timeout, tls …).
 * The body is only fetched when assertions need it, parsed in memory, and never stored (only small scrubbed `actual`s).
 */
export async function runCheck(m: DueMonitor, fetcher: SafeFetch): Promise<CheckOutcome> {
  if (m.cors !== undefined) return runCorsCheck(m, m.cors, fetcher);
  const needBody = m.assertions.length > 0;
  const r = await fetcher({ url: m.url, readBody: needBody, totalMs: m.timeoutMs });
  if (!r.ok) return fetchFailed(r);
  const base = { status: r.status, ms: r.ms, bytes: r.bytes };
  if (!statusMatches(r.status, m.expectedStatus)) return { class: 'fail', errorCode: 'status_mismatch', assertions: [], ...base };
  if (needBody) {
    let json: unknown;
    try {
      if (r.encoded || r.body === null) throw new Error('undecodable');
      json = JSON.parse(r.body.toString('utf8'));
    } catch {
      return { class: 'fail', errorCode: 'bad_json', assertions: [], ...base };
    }
    const results = evaluateAssertions(json, m.assertions);
    if (results.some((x) => !x.ok)) return { class: 'fail', errorCode: 'assertion_failed', assertions: results, ...base };
    if (m.latencyThresholdMs !== null && r.ms > m.latencyThresholdMs) return { class: 'fail', errorCode: 'slow', assertions: results, ...base };
    return { class: 'pass', errorCode: null, assertions: results, ...base };
  }
  if (m.latencyThresholdMs !== null && r.ms > m.latencyThresholdMs) return { class: 'fail', errorCode: 'slow', assertions: [], ...base };
  return { class: 'pass', errorCode: null, assertions: [], ...base };
}
