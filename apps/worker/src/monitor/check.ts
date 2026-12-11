import type { CheckOutcome, DueMonitor } from '@signal/db';
import { evaluateAssertions, statusMatches } from '@signal/shared';
import type { SafeFetch } from './safe-fetch';

/**
 * ONE check = one safeFetch + the judgement. Pure apart from the fetch. Result classes (I11):
 *  - blocked_target: the target is not ours to fetch (private/denied). Not judged, never an outage alert.
 *  - internal_error: OUR side (resolver down, busy). Never alerts a customer.
 *  - fail: the target answered wrongly / not at all (status, latency, assertion, timeout, tls …).
 * The body is only fetched when assertions need it, parsed in memory, and never stored (only small scrubbed `actual`s).
 */
export async function runCheck(m: DueMonitor, fetcher: SafeFetch): Promise<CheckOutcome> {
  const needBody = m.assertions.length > 0;
  const r = await fetcher({ url: m.url, readBody: needBody, totalMs: m.timeoutMs });
  if (!r.ok) {
    if (r.code === 'blocked_target') return { class: 'blocked_target', status: r.status, ms: r.ms, errorCode: 'blocked_target', bytes: null, assertions: [] };
    if (r.code === 'dns_unavailable') return { class: 'internal_error', status: null, ms: r.ms, errorCode: 'dns_unavailable', bytes: null, assertions: [] };
    return { class: 'fail', status: r.status, ms: r.ms, errorCode: r.code, bytes: null, assertions: [] };
  }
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
