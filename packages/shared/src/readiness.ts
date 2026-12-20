// Production-readiness checks (P1.11). Pure functions over facts from OUR OWN data. Three answers: pass, fail,
// unknown. unknown is never shown or counted as pass: no data means no claim. Every check says what it cannot know.
// Synthetic test events are excluded from the facts.
import type { Severity } from './detect';
import { classifyProbe, type ProbeFacts } from './diagnosis';
import { HINTS, type FixCode } from './fix-catalog';

export const READINESS_CHECK_IDS = [
  'receiving_data', 'signature_verified', 'mode_consistent', 'outbound_timeouts', 'outcomes_reported', 'no_incomplete',
  // Workflow A (P2.9).
  'gateway_open', 'writes_allowed', 'settings_present', 'applied_once',
  // Workflows B and C (P3.8, P4.7).
  'public_addresses', 'routes_in_time', 'cors_allows_site', 'redirects_consistent', 'sign_in_failures', 'responses_consistent',
] as const;
export type ReadinessCheckId = (typeof READINESS_CHECK_IDS)[number];
export const READINESS_STATUSES = ['pass', 'fail', 'unknown'] as const;
export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

/** Fewer route requests than this say nothing about sign-in failures. */
export const SIGN_IN_SAMPLE = 20;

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
  /** The endpoint check of this environment, or null when none is set up. */
  probe: ProbeFacts | null;
  lastVerifiedAt: string | null;
  /** Open incidents whose failed step is a blocked write or one that changed no rows. */
  blockedWrites: number;
  /** Successful handler steps in the window that reported at least one changed row. */
  confirmedWrites: number;
  settingsChecked: number;
  settingsMissing: number;
  repeatsSkipped: number;
  openDoubleProcessed: number;
  urlsChecked: number;
  openUrlIncidents: number;
  routeRequests: number;
  openRouteTimeouts: number;
  corsPassing: number;
  corsFailing: number;
  /** null = no sign-in redirect settings declared. */
  redirectsInconsistent: boolean | null;
  openAuthSpikes: number;
  shapedRoutes: number;
  openShapeIncidents: number;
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
  {
    id: 'gateway_open', title: 'The platform lets provider requests reach your code', severity: 'high', code: 'CFG_GATEWAY_BLOCKED',
    cannotKnow: 'Whether a 401 or 403 came from the platform or from your own code: the check sends a plain GET.',
    whenUnknown: 'Add your webhook URL as an endpoint check, or receive one webhook whose signature verifies.',
    evaluate: (f) => {
      const probe = classifyProbe(f.probe);
      // A verified webhook that arrived after the check is newer proof than the check itself.
      const provenSince = probe === 'gateway_auth' && f.lastVerifiedAt !== null && f.lastVerifiedAt > (f.probe?.checkedAt ?? '');
      return verdict(probe === 'gateway_auth' && !provenSince, probe === 'reachable' || f.validSignatures > 0,
        { verified: f.validSignatures, ...(f.probe?.status === null || f.probe?.status === undefined ? {} : { probe_status: f.probe.status }) });
    },
  },
  {
    id: 'writes_allowed', title: 'Database writes from your webhook work', severity: 'high', code: 'CFG_WRITES_BLOCKED',
    cannotKnow: 'Writes that are not reported with ctx.db(), and writes that return no row count (for example a database function).',
    whenUnknown: 'Report a write with ctx.db(name, result, { expectRows: 1 }) after .select(), then receive a webhook.',
    evaluate: (f) => verdict(f.blockedWrites > 0, f.confirmedWrites > 0, { blocked: f.blockedWrites, confirmed: f.confirmedWrites }),
  },
  {
    id: 'settings_present', title: 'Required settings are present', severity: 'high', code: 'CFG_ENV_MISSING',
    cannotKnow: 'Settings your code does not list in requireEnv(), and whether a value is correct.',
    whenUnknown: 'List the names your function needs with monitor.requireEnv() and deploy.',
    evaluate: (f) => verdict(f.settingsMissing > 0, f.settingsChecked > 0, { checked: f.settingsChecked, missing: f.settingsMissing }),
  },
  {
    id: 'applied_once', title: 'Repeated events are applied once', severity: 'medium', code: 'CFG_NOT_IDEMPOTENT',
    cannotKnow: 'How your handler treats a repeat that has not arrived yet.',
    whenUnknown: 'Send the same test event twice from your provider and check the second run is reported as skipped.',
    // No double processing alone proves nothing: it takes a repeat that was skipped.
    evaluate: (f) => verdict(f.openDoubleProcessed > 0, f.repeatsSkipped > 0, { repeats_skipped: f.repeatsSkipped, open_incidents: f.openDoubleProcessed }),
  },
  {
    id: 'public_addresses', title: 'No local or preview address is configured', severity: 'high', code: 'CFG_ADDRESS_NOT_PUBLIC',
    cannotKnow: 'Addresses your code does not list in checkConfig(), and the webhook addresses registered at your providers.',
    whenUnknown: 'List your public addresses with monitor.checkConfig({ urls: { APP_URL: ... } }) and deploy.',
    evaluate: (f) => verdict(f.openUrlIncidents > 0, f.urlsChecked > 0, { checked: f.urlsChecked, open_incidents: f.openUrlIncidents }),
  },
  {
    id: 'routes_in_time', title: 'API routes finish in time', severity: 'medium', code: 'CFG_ROUTE_TOO_SLOW',
    cannotKnow: 'Routes you have not wrapped, and requests that never reached your code.',
    whenUnknown: 'Wrap your API routes with monitor.route(), monitor.express() or monitor.fastify() and use the app.',
    evaluate: (f) => verdict(f.openRouteTimeouts > 0, f.routeRequests > 0, { requests: f.routeRequests, open_incidents: f.openRouteTimeouts }),
  },
  {
    id: 'cors_allows_site', title: 'Your website is allowed to call your API', severity: 'high', code: 'CFG_CORS_BLOCKED',
    cannotKnow: 'What a real browser does with cached answers, and addresses you have not set up a CORS check for.',
    whenUnknown: 'Add a CORS check on the API monitors page.',
    evaluate: (f) => verdict(f.corsFailing > 0, f.corsPassing > 0, { passing: f.corsPassing, failing: f.corsFailing }),
  },
  {
    id: 'redirects_consistent', title: 'Sign-in redirect settings match', severity: 'medium', code: 'CFG_REDIRECT_MISMATCH',
    cannotKnow: 'What is actually registered at your sign-in provider: Signal compares only what you entered.',
    whenUnknown: 'Enter your website address and redirect addresses under Settings → Sign-in redirects.',
    evaluate: (f) => verdict(f.redirectsInconsistent === true, f.redirectsInconsistent === false, {}),
  },
  {
    id: 'sign_in_failures', title: 'Sign-ins are not being refused more than usual', severity: 'high', code: 'CFG_SIGNIN_FAILING',
    cannotKnow: 'Whether a refused request should have been allowed, and routes you have not wrapped.',
    whenUnknown: 'Wrap your protected routes and let them receive at least 20 requests.',
    evaluate: (f) => verdict(f.openAuthSpikes > 0, f.routeRequests >= SIGN_IN_SAMPLE, { requests: f.routeRequests, open_incidents: f.openAuthSpikes }),
  },
  {
    id: 'responses_consistent', title: 'API routes answer in one shape', severity: 'low', code: 'CFG_RESPONSE_MIXED',
    cannotKnow: 'Routes without response checking, and whether the shape is the right one.',
    whenUnknown: 'Turn on shape: true for your API routes and use the app.',
    evaluate: (f) => verdict(f.openShapeIncidents > 0, f.shapedRoutes > 0, { routes: f.shapedRoutes, open_incidents: f.openShapeIncidents }),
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
