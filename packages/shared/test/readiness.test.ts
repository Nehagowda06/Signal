import { describe, expect, it } from 'vitest';
import { evaluateReadiness, READINESS_CHECK_IDS, READINESS_CHECKS, readinessView, type ReadinessFacts, type ReadinessStatus } from '../src';

const NONE: ReadinessFacts = {
  lastPingAt: null, lastEventAt: null, recentEvents: 0, validSignatures: 0, invalidSignatures: 0, uncheckedSignatures: 0, livemodeReported: 0,
  envMismatches: 0, calls: 0, callsWithoutTimeout: 0, finished: 0, unfinishedSettled: 0, openIncomplete: 0,
  probe: null, lastVerifiedAt: null, blockedWrites: 0, confirmedWrites: 0, settingsChecked: 0, settingsMissing: 0, repeatsSkipped: 0, openDoubleProcessed: 0,
  urlsChecked: 0, openUrlIncidents: 0, routeRequests: 0, openRouteTimeouts: 0, corsPassing: 0, corsFailing: 0, redirectsInconsistent: null,
  openAuthSpikes: 0, shapedRoutes: 0, openShapeIncidents: 0,
};
const T = '2026-06-01T12:00:00.000Z';
const GOOD: ReadinessFacts = {
  ...NONE, lastPingAt: T, lastEventAt: T, recentEvents: 3, validSignatures: 3, livemodeReported: 3, calls: 2, finished: 3,
  lastVerifiedAt: T, confirmedWrites: 2, settingsChecked: 3, repeatsSkipped: 1,
  urlsChecked: 2, routeRequests: 40, corsPassing: 1, redirectsInconsistent: false, shapedRoutes: 2,
};
const probe = (status: number, checkedAt = T) => ({ checkedAt, class: 'pass' as const, status, errorCode: null });
const statuses = (f: ReadinessFacts): Record<string, ReadinessStatus> => Object.fromEntries(evaluateReadiness(f).map((r) => [r.id, r.status]));

describe('readiness checks (P1.11)', () => {
  it('all good → all pass', () => {
    expect(Object.values(statuses(GOOD))).toEqual(READINESS_CHECK_IDS.map(() => 'pass'));
  });

  it('no data → nothing passes; only "nothing ever arrived" is a fail', () => {
    expect(statuses(NONE)).toEqual({
      receiving_data: 'fail', signature_verified: 'unknown', mode_consistent: 'unknown', outbound_timeouts: 'unknown', outcomes_reported: 'unknown', no_incomplete: 'unknown',
      gateway_open: 'unknown', writes_allowed: 'unknown', settings_present: 'unknown', applied_once: 'unknown',
      public_addresses: 'unknown', routes_in_time: 'unknown', cors_allows_site: 'unknown', redirects_consistent: 'unknown', sign_in_failures: 'unknown', responses_consistent: 'unknown',
    });
  });

  it.each([
    ['receiving_data', { lastPingAt: T }, 'unknown'], // connected but quiet: cannot tell
    ['receiving_data', { ...GOOD, recentEvents: 0 }, 'unknown'],
    ['signature_verified', { ...GOOD, invalidSignatures: 1 }, 'fail'],
    ['signature_verified', { ...GOOD, uncheckedSignatures: 1 }, 'fail'],
    ['mode_consistent', { ...GOOD, envMismatches: 1 }, 'fail'],
    ['outbound_timeouts', { ...GOOD, callsWithoutTimeout: 1 }, 'fail'],
    ['outcomes_reported', { unfinishedSettled: 2 }, 'fail'],
    ['no_incomplete', { ...GOOD, openIncomplete: 1 }, 'fail'],
    ['gateway_open', { probe: probe(401) }, 'fail'],
    ['gateway_open', { probe: probe(400) }, 'pass'],
    ['gateway_open', { probe: probe(404) }, 'unknown'], // not about the login check
    ['gateway_open', { probe: { checkedAt: T, class: 'internal_error' as const, status: null, errorCode: null } }, 'unknown'], // our fault
    ['gateway_open', { ...GOOD, probe: probe(401, '2026-06-01T11:00:00.000Z') }, 'pass'], // a verified webhook arrived after the check
    ['gateway_open', { ...GOOD, probe: probe(401, '2026-06-01T13:00:00.000Z') }, 'fail'],
    ['writes_allowed', { ...GOOD, blockedWrites: 1 }, 'fail'],
    ['writes_allowed', { ...GOOD, confirmedWrites: 0 }, 'unknown'],
    ['settings_present', { ...GOOD, settingsMissing: 1 }, 'fail'],
    ['applied_once', { ...GOOD, openDoubleProcessed: 1 }, 'fail'],
    ['applied_once', { ...GOOD, repeatsSkipped: 0 }, 'unknown'], // never saw a repeat: no claim
    ['public_addresses', { ...GOOD, openUrlIncidents: 1 }, 'fail'],
    ['routes_in_time', { ...GOOD, openRouteTimeouts: 1 }, 'fail'],
    ['cors_allows_site', { ...GOOD, corsFailing: 1 }, 'fail'],
    ['redirects_consistent', { ...GOOD, redirectsInconsistent: true }, 'fail'],
    ['sign_in_failures', { ...GOOD, openAuthSpikes: 1 }, 'fail'],
    ['sign_in_failures', { ...GOOD, routeRequests: 19 }, 'unknown'],
    ['responses_consistent', { ...GOOD, openShapeIncidents: 1 }, 'fail'],
  ] as const)('%s with %o → %s', (id, patch, expected) => {
    expect(statuses({ ...NONE, ...patch })[id]).toBe(expected);
  });

  it('view: never-run checks are unknown (not pass); only a failure names a code and causes; every check says what it cannot know', () => {
    const never = readinessView([]);
    expect(never.map((c) => [c.status, c.code, c.checkedAt])).toEqual(READINESS_CHECK_IDS.map(() => ['unknown', null, null]));
    for (const c of never) expect(c.steps).toHaveLength(1);
    const view = readinessView(evaluateReadiness({ ...GOOD, invalidSignatures: 2 }).map((r) => ({ checkId: r.id, status: r.status, evidence: r.evidence, checkedAt: T })));
    const sig = view.find((c) => c.id === 'signature_verified');
    expect(sig).toMatchObject({ status: 'fail', code: 'CFG_SIGNATURE_UNVERIFIED' });
    expect(sig?.evidence).toContainEqual({ key: 'rejected', label: 'Rejected', value: '2' });
    expect(sig?.causes.length).toBeGreaterThan(0);
    expect(view.find((c) => c.id === 'receiving_data')).toMatchObject({ status: 'pass', code: null, observed: null, causes: [], steps: [] });
    for (const c of READINESS_CHECKS) expect(c.cannotKnow.length).toBeGreaterThan(10);
  });
});
