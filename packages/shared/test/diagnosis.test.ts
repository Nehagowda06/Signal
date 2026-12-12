import { describe, expect, it } from 'vitest';
import {
  classifyProbe, diagnose, DIAGNOSIS_SCENARIOS, DIAGNOSIS_STOPPED_AFTER_MS, HYPOTHESIS_IDS, PROBE_CLASSES, type DiagnosisFacts, type HypothesisId, type ProbeFacts,
} from '../src';

// P2.6: scenario fixtures → expected scenario and ranking. The ranking is a heuristic; these pin it so a change is deliberate.
const NOW = '2026-06-01T12:00:00.000Z';
const ago = (ms: number): string => new Date(Date.parse(NOW) - ms).toISOString();
const H = 3_600_000;

const base: DiagnosisFacts = {
  env: 'live', now: NOW, sdkPingAt: ago(H), eventsEver: 0, lastEventAt: null, otherModeEvents: 0, validSignatures: 0, invalidSignatures: 0,
  uncheckedSignatures: 0, envMismatches: 0, processed: 0, failed: 0, openEnvVarMissing: 0, probe: null,
};
const probe = (status: number | null, over: Partial<ProbeFacts> = {}): ProbeFacts =>
  ({ checkedAt: ago(60_000), class: status === null ? 'fail' : 'pass', status, errorCode: null, ...over });
const ids = (f: DiagnosisFacts): HypothesisId[] => diagnose(f).hypotheses.map((h) => h.id);

describe('classifyProbe', () => {
  it.each([
    [200, 'reachable'], [204, 'reachable'], [400, 'reachable'], [405, 'reachable'],
    [401, 'gateway_auth'], [403, 'gateway_auth'], [404, 'not_found'], [500, 'crashing'], [502, 'crashing'], [503, 'crashing'],
    [301, 'other'], [410, 'other'], [429, 'other'], [422, 'other'],
  ] as const)('status %i → %s', (status, cls) => {
    expect(classifyProbe(probe(status))).toBe(cls);
  });
  it('no answer: network failures are unreachable, other failures are not guessed', () => {
    for (const code of ['dns_fail', 'connect_fail', 'tls_fail', 'timeout']) expect(classifyProbe(probe(null, { errorCode: code }))).toBe('unreachable');
    expect(classifyProbe(probe(null, { errorCode: 'too_many_redirects' }))).toBe('other');
    expect(classifyProbe(probe(null, { errorCode: null }))).toBe('other');
  });
  it('no probe, no result yet, and results that are not the customer\'s fault', () => {
    expect(classifyProbe(null)).toBe('no_probe');
    expect(classifyProbe({ checkedAt: null, class: null, status: null, errorCode: null })).toBe('pending');
    expect(classifyProbe(probe(null, { class: 'blocked_target', errorCode: 'blocked_target' }))).toBe('not_judged');
    expect(classifyProbe(probe(null, { class: 'internal_error', errorCode: 'dns_unavailable' }))).toBe('not_judged');
    expect(PROBE_CLASSES).toContain('not_judged');
  });
});

describe('scenario: never any event', () => {
  const f = { ...base };
  it('probe 404 → wrong or missing function first', () => {
    const d = diagnose({ ...f, probe: probe(404) });
    expect(d.scenario).toBe('never_any_event');
    expect(d.hypotheses[0]).toMatchObject({ id: 'endpoint_not_found', rank: 1, confidence: 'high', basis: 'hypothesis' });
  });
  it('probe 401 → JWT verification first (label Hypothesis, with the next action)', () => {
    const d = diagnose({ ...f, probe: probe(401) });
    expect(d.hypotheses[0]?.id).toBe('jwt_verification_on');
    expect(d.hypotheses[0]?.nextAction).toMatch(/verify_jwt|no-verify-jwt/);
  });
  it('probe 500 → crashing first; probe timeout → unreachable first', () => {
    expect(ids({ ...f, probe: probe(500) })[0]).toBe('endpoint_crashing');
    expect(ids({ ...f, probe: probe(null, { errorCode: 'timeout' }) })[0]).toBe('endpoint_unreachable');
  });
  it('probe answers and the SDK never reported → SDK first, provider second', () => {
    expect(ids({ ...f, sdkPingAt: null, probe: probe(405) }).slice(0, 2)).toEqual(['sdk_not_reporting', 'provider_not_sending']);
  });
  it('probe answers and the SDK did report → provider first, unwrapped handler second', () => {
    expect(ids({ ...f, probe: probe(200) }).slice(0, 2)).toEqual(['provider_not_sending', 'handler_not_wrapped']);
  });
  it('no probe: still ranks, and says how to get a better answer', () => {
    const d = diagnose(f);
    expect(d.hypotheses.length).toBeGreaterThan(0);
    expect(d.notes.join(' ')).toMatch(/endpoint check/i);
  });
  it('a probe we could not judge is said so, not blamed on the app', () => {
    const d = diagnose({ ...f, probe: probe(null, { class: 'blocked_target', errorCode: 'blocked_target' }) });
    expect(d.notes.join(' ')).toMatch(/could not be judged/);
    expect(d.hypotheses.map((h) => h.id)).not.toContain('endpoint_unreachable');
  });
  it('probe still pending → asks to run it, no endpoint guess', () => {
    const d = diagnose({ ...f, probe: { checkedAt: null, class: null, status: null, errorCode: null } });
    expect(d.notes.join(' ')).toMatch(/has not run yet/);
    expect(d.hypotheses.map((h) => h.id)).not.toContain('endpoint_not_found');
  });
});

describe('scenario: only the other mode receives', () => {
  const f = { ...base, otherModeEvents: 12 };
  it('live has none, test has some → missing endpoint in this mode first', () => {
    const d = diagnose({ ...f, probe: probe(200) });
    expect(d.scenario).toBe('only_other_mode');
    expect(d.hypotheses[0]?.id).toBe('endpoint_not_in_this_mode');
    expect(ids({ ...f, probe: probe(200) })).toContain('other_mode_key_used');
  });
  it('works the same the other way round (test has none, live has some)', () => {
    expect(diagnose({ ...f, env: 'test' }).scenario).toBe('only_other_mode');
  });
  it('a dead URL outranks the mode guess; a missing setting is named when reported', () => {
    expect(ids({ ...f, probe: probe(404) })[0]).toBe('endpoint_not_found');
    expect(ids({ ...f, openEnvVarMissing: 2, probe: probe(200) })).toContain('env_var_missing');
  });
});

describe('scenario: events stopped', () => {
  const stopped = { ...base, eventsEver: 40, lastEventAt: ago(DIAGNOSIS_STOPPED_AFTER_MS + H) };
  it('older than a day → stopped; exactly at the limit is not stopped yet', () => {
    expect(diagnose(stopped).scenario).toBe('events_stopped');
    expect(diagnose({ ...stopped, lastEventAt: ago(DIAGNOSIS_STOPPED_AFTER_MS) }).scenario).toBe('no_problem_seen');
  });
  it('after a deploy the URL is gone / protected / crashing', () => {
    expect(ids({ ...stopped, probe: probe(404) })[0]).toBe('endpoint_not_found');
    expect(ids({ ...stopped, probe: probe(403) })[0]).toBe('jwt_verification_on');
    expect(ids({ ...stopped, probe: probe(503) })[0]).toBe('endpoint_crashing');
  });
  it('URL fine → provider side and quiet traffic stay as honest candidates, quiet last', () => {
    const list = ids({ ...stopped, probe: probe(200) });
    expect(list[0]).toBe('provider_endpoint_disabled');
    expect(list.at(-1)).toBe('quiet_traffic');
  });
});

describe('scenario: all signatures invalid', () => {
  const f = { ...base, eventsEver: 9, lastEventAt: ago(H), invalidSignatures: 9 };
  it('wrong secret first; body handling second', () => {
    const d = diagnose(f);
    expect(d.scenario).toBe('all_signatures_invalid');
    expect(d.hypotheses.slice(0, 2).map((h) => h.id)).toEqual(['wrong_signing_secret', 'body_modified_before_verify']);
  });
  it('mode mismatches put mixed modes first', () => {
    expect(ids({ ...f, envMismatches: 3 })[0]).toBe('mode_mixed');
  });
  it('one valid signature is not "all invalid"', () => {
    expect(diagnose({ ...f, validSignatures: 1 }).scenario).toBe('no_problem_seen');
  });
});

describe('scenario: all runs failed', () => {
  const f = { ...base, eventsEver: 9, lastEventAt: ago(H), validSignatures: 9, failed: 9 };
  it('handler error first', () => {
    const d = diagnose(f);
    expect(d.scenario).toBe('all_failed');
    expect(d.hypotheses[0]?.id).toBe('handler_throws');
  });
  it('a reported missing setting outranks it', () => {
    expect(ids({ ...f, openEnvVarMissing: 1 })[0]).toBe('env_var_missing');
  });
  it('one success is not "all failed"', () => {
    expect(diagnose({ ...f, processed: 1 }).scenario).toBe('no_problem_seen');
  });
});

describe('no problem', () => {
  it('healthy data → no hypotheses, nothing invented', () => {
    const d = diagnose({ ...base, eventsEver: 30, lastEventAt: ago(H), validSignatures: 30, processed: 30 });
    expect(d).toMatchObject({ scenario: 'no_problem_seen', hypotheses: [] });
  });
});

describe('output rules', () => {
  const fixtures: DiagnosisFacts[] = [
    base, { ...base, otherModeEvents: 3 }, { ...base, eventsEver: 5, lastEventAt: ago(3 * DIAGNOSIS_STOPPED_AFTER_MS) },
    { ...base, eventsEver: 5, lastEventAt: ago(H), invalidSignatures: 5, envMismatches: 1 }, { ...base, eventsEver: 5, lastEventAt: ago(H), failed: 5, openEnvVarMissing: 1 },
    { ...base, probe: probe(404) }, { ...base, probe: probe(401) }, { ...base, probe: probe(null, { errorCode: 'dns_fail' }) },
  ];
  it('every scenario is reachable from the fixtures', () => {
    const seen = new Set(fixtures.map((f) => diagnose(f).scenario));
    expect(seen).toEqual(new Set(['never_any_event', 'only_other_mode', 'events_stopped', 'all_signatures_invalid', 'all_failed']));
    expect(DIAGNOSIS_SCENARIOS).toContain('no_problem_seen');
  });
  it('ranks run 1..n without gaps, ids are unique, and the same facts give the same answer', () => {
    for (const f of fixtures) {
      const d = diagnose(f);
      expect(d.hypotheses.map((h) => h.rank)).toEqual(d.hypotheses.map((_h, i) => i + 1));
      expect(new Set(d.hypotheses.map((h) => h.id)).size).toBe(d.hypotheses.length);
      expect(diagnose(f)).toEqual(d);
    }
  });
  it('every hypothesis: labelled Hypothesis, has evidence and exactly one next action; every sentence is plain text', () => {
    const plain = /^[^`<>]*$/;
    for (const f of fixtures) {
      const d = diagnose(f);
      for (const h of d.hypotheses) {
        expect(h.basis).toBe('hypothesis');
        expect(h.evidence.length).toBeGreaterThan(0);
        for (const s of [h.title, h.nextAction, ...h.evidence]) expect(s).toMatch(plain);
        expect(HYPOTHESIS_IDS).toContain(h.id);
      }
      for (const s of [d.summary, ...d.notes, ...d.cannotKnow, ...d.observed.flatMap((o) => [o.label, o.value])]) expect(s).toMatch(plain);
      expect(d.cannotKnow.length).toBeGreaterThan(0);
    }
  });
  it('hostile text in a probe error code never reaches the output', () => {
    const d = diagnose({ ...base, probe: probe(null, { errorCode: 'Bearer sk_live_abc <script>' }) });
    expect(JSON.stringify(d)).not.toMatch(/sk_live|Bearer|<script>/);
  });
});
