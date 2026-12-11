// Production-readiness checks (P1.11). Pure functions over facts from OUR OWN data. Three answers: pass, fail,
// unknown. unknown is never shown or counted as pass: no data means no claim. Every check says what it cannot know.
// Synthetic test events are excluded from the facts.
import type { Severity } from './detect';
import { HINTS, type FixCode } from './fix-catalog';

export const READINESS_CHECK_IDS = [
  'receiving_data', 'signature_verified', 'mode_consistent', 'outbound_timeouts', 'outcomes_reported', 'no_incomplete',
] as const;
export type ReadinessCheckId = (typeof READINESS_CHECK_IDS)[number];
export const READINESS_STATUSES = ['pass', 'fail', 'unknown'] as const;
export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

/** A delivery without an outcome younger than this may simply still be running. */
export const OUTCOME_SETTLE_MS = 600_000;

/** Aggregates for one environment inside the window. Timestamps are server times (ISO). */
export interface ReadinessFacts {
  lastPingAt: string | null;
  lastEventAt: string | null;
  recentEvents: number;
  validSignatures: number;
  invalidSignatures: number;
  uncheckedSignatures: number;
  livemodeReported: number;
  envMismatches: number;
  calls: number;
  callsWithoutTimeout: number;
  finished: number;
  unfinishedSettled: number;
  openIncomplete: number;
}

export type ReadinessEvidence = Record<string, string | number>;
export interface ReadinessOutcome {
  status: ReadinessStatus;
  evidence: ReadinessEvidence;
}

export interface ReadinessCheck {
  id: ReadinessCheckId;
  title: string;
  severity: Severity;
  /** Fix code shown when the check fails. */
  code: FixCode;
  cannotKnow: string;
  /** What to do to turn "unknown" into an answer. */
  whenUnknown: string;
  evaluate(facts: ReadinessFacts): ReadinessOutcome;
}

const verdict = (fail: boolean, pass: boolean, evidence: ReadinessEvidence): ReadinessOutcome =>
  ({ status: fail ? 'fail' : pass ? 'pass' : 'unknown', evidence });

export const READINESS_CHECKS: readonly ReadinessCheck[] = [
  {
    id: 'receiving_data', title: 'Signal is receiving data', severity: 'high', code: 'CFG_NOT_RECEIVING',
    cannotKnow: 'Whether your provider sent events that never reached your app.',
    whenUnknown: 'Trigger a webhook from your provider (or wait for the next real one), then run the checks again.',
    evaluate: (f) => verdict(
      f.lastPingAt === null && f.lastEventAt === null,
      f.recentEvents > 0,
      { events: f.recentEvents, ...(f.lastPingAt === null ? {} : { last_ping: f.lastPingAt }), ...(f.lastEventAt === null ? {} : { last_event: f.lastEventAt }) },
    ),
  },
  {
    id: 'signature_verified', title: 'Webhook signatures are verified', severity: 'high', code: 'CFG_SIGNATURE_UNVERIFIED',
    cannotKnow: 'Whether a rejected request really came from your provider, or whether verification uses the right secret for events you have not received yet.',
    whenUnknown: 'Receive at least one webhook through a handler that calls ctx.verify().',
    evaluate: (f) => verdict(f.invalidSignatures + f.uncheckedSignatures > 0, f.validSignatures > 0,
      { verified: f.validSignatures, rejected: f.invalidSignatures, unchecked: f.uncheckedSignatures }),
  },
  {
    id: 'mode_consistent', title: 'Test and live mode are not mixed', severity: 'high', code: 'CFG_MODE_MIXED',
    cannotKnow: 'The mode of events from providers that do not report one.',
    whenUnknown: 'Receive an event that carries a mode (for Stripe: livemode).',
    evaluate: (f) => verdict(f.envMismatches > 0, f.livemodeReported > 0, { checked: f.livemodeReported, mismatched: f.envMismatches }),
  },
  {
    id: 'outbound_timeouts', title: 'Outbound calls have timeouts', severity: 'medium', code: 'CFG_NO_TIMEOUT',
    cannotKnow: 'Calls that do not go through ctx.fetch().',
    whenUnknown: 'Make outbound calls inside the handler with ctx.fetch() so they are reported.',
    evaluate: (f) => verdict(f.callsWithoutTimeout > 0, f.calls > 0, { calls: f.calls, without_timeout: f.callsWithoutTimeout }),
  },
  {
    id: 'outcomes_reported', title: 'Handlers report how they ended', severity: 'high', code: 'CFG_OUTCOME_MISSING',
    cannotKnow: 'Whether work done after the response (background tasks) succeeded.',
    whenUnknown: 'Receive a webhook through monitor.webhook() so a start and a finish are reported.',
    evaluate: (f) => verdict(f.finished === 0 && f.unfinishedSettled > 0, f.finished > 0,
      { finished: f.finished, without_outcome: f.unfinishedSettled }),
  },
  {
    id: 'no_incomplete', title: 'No handler run is stuck', severity: 'high', code: 'CFG_INCOMPLETE',
    cannotKnow: 'Runs younger than the provider deadline, and runs whose start never reached Signal.',
    whenUnknown: 'Receive at least one webhook and let it finish.',
    evaluate: (f) => verdict(f.openIncomplete > 0, f.finished > 0, { open_incomplete: f.openIncomplete, finished: f.finished }),
  },
];

export const evaluateReadiness = (facts: ReadinessFacts): { id: ReadinessCheckId; status: ReadinessStatus; evidence: ReadinessEvidence }[] =>
  READINESS_CHECKS.map((c) => ({ id: c.id, ...c.evaluate(facts) }));

export interface ReadinessView {
  id: ReadinessCheckId;
  title: string;
  severity: Severity;
  status: ReadinessStatus;
  checkedAt: string | null;
  evidence: { key: string; label: string; value: string }[];
  cannotKnow: string;
  /** Hint: only a failed check names a code, an observation and causes; unknown only says how to get an answer. */
  code: FixCode | null;
  observed: string | null;
  causes: readonly string[];
  steps: readonly string[];
}

/** Stored results → what the dashboard shows. A check with no stored result is unknown, never pass. */
export function readinessView(stored: readonly { checkId: string; status: ReadinessStatus; evidence: ReadinessEvidence; checkedAt: string }[]): ReadinessView[] {
  const byId = new Map(stored.map((s) => [s.checkId, s]));
  return READINESS_CHECKS.map((c) => {
    const s = byId.get(c.id);
    const status = s?.status ?? 'unknown';
    const hint = HINTS[c.code];
    const failed = status === 'fail';
    return {
      id: c.id, title: c.title, severity: c.severity, status, checkedAt: s?.checkedAt ?? null, cannotKnow: c.cannotKnow,
      evidence: hint.fields.flatMap(([key, label]) => {
        const v = s?.evidence[key];
        return v === undefined ? [] : [{ key, label, value: String(v) }];
      }),
      code: failed ? c.code : null,
      observed: failed ? hint.observed : null,
      causes: failed ? hint.causes : [],
      steps: failed ? hint.steps : status === 'unknown' ? [c.whenUnknown] : [],
    };
  });
}
