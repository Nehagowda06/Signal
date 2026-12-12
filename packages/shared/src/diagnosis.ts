// "Webhook not triggering" diagnosis (P2.6). Pure: facts from OUR OWN data in, ranked hypotheses out. Facts are numbers, enums and
// server timestamps only: no customer text reaches the output (every sentence below is a fixed template), so nothing here needs
// fencing (I12). Two kinds of statement, never mixed (I11): `observed` = Evidence (what we counted), `hypotheses` = Hypothesis
// (what might explain it, with a confidence and ONE next action). A confidence is a ranking aid, never a probability.
import type { CheckClass } from './monitor';
import { CHECK_ERROR_CODES } from './monitor';

export const DIAGNOSIS_WINDOW_MS = 7 * 86_400_000;
/** No webhook for this long, after earlier ones, counts as "stopped". Quiet apps may legitimately be quiet: see quiet_traffic. */
export const DIAGNOSIS_STOPPED_AFTER_MS = 24 * 3_600_000;

/** The probe judges nothing about status: any answer is a pass, so only "no answer" can fail. */
export const PROBE_EXPECTED_STATUS = [{ from: 100, to: 599 }] as const;
export const PROBE_INTERVAL_S = 3600;

export const PROBE_CLASSES = ['no_probe', 'pending', 'not_judged', 'reachable', 'gateway_auth', 'not_found', 'crashing', 'unreachable', 'other'] as const;
export type ProbeClass = (typeof PROBE_CLASSES)[number];

export interface ProbeFacts {
  checkedAt: string | null;
  class: CheckClass | null;
  status: number | null;
  errorCode: string | null;
}

const UNREACHABLE_CODES: ReadonlySet<string> = new Set(['dns_fail', 'connect_fail', 'tls_fail', 'timeout']);

/** Heuristic (label Hypothesis wherever it is shown): a GET says little about a POST-only handler, so only coarse classes. */
export function classifyProbe(p: ProbeFacts | null): ProbeClass {
  if (p === null) return 'no_probe';
  if (p.checkedAt === null || p.class === null) return 'pending';
  // Not the customer's fault (I11): we could not fetch it (private/denied target) or we failed ourselves.
  if (p.class === 'blocked_target' || p.class === 'internal_error') return 'not_judged';
  const s = p.status;
  if (s === null) return p.errorCode !== null && UNREACHABLE_CODES.has(p.errorCode) ? 'unreachable' : 'other';
  if ((s >= 200 && s <= 299) || s === 400 || s === 405) return 'reachable';
  if (s === 401 || s === 403) return 'gateway_auth';
  if (s === 404) return 'not_found';
  if (s >= 500 && s <= 599) return 'crashing';
  return 'other';
}

export interface DiagnosisFacts {
  /** The environment being diagnosed; `otherMode` is the other one of the project. */
  env: 'test' | 'live';
  now: string;
  sdkPingAt: string | null;
  /** Non-synthetic deliveries ever received in this environment (an invalid-signature delivery counts: it did arrive). */
  eventsEver: number;
  lastEventAt: string | null;
  otherModeEvents: number;
  // Window (DIAGNOSIS_WINDOW_MS) counts, non-synthetic
  validSignatures: number;
  invalidSignatures: number;
  uncheckedSignatures: number;
  envMismatches: number;
  processed: number;
  failed: number;
  openEnvVarMissing: number;
  probe: ProbeFacts | null;
}

export const DIAGNOSIS_SCENARIOS = ['only_other_mode', 'never_any_event', 'events_stopped', 'all_signatures_invalid', 'all_failed', 'no_problem_seen'] as const;
export type DiagnosisScenario = (typeof DIAGNOSIS_SCENARIOS)[number];
export const HYPOTHESIS_CONFIDENCE = ['high', 'medium', 'low'] as const;
export type HypothesisConfidence = (typeof HYPOTHESIS_CONFIDENCE)[number];

interface HypothesisText { title: string; nextAction: string }

const TEXT = {
  endpoint_not_found: {
    title: 'The webhook URL points at a function that is not there',
    nextAction: 'Compare the URL in your provider dashboard with the name and project of your deployed function, and deploy the function if it is missing.',
  },
  jwt_verification_on: {
    title: 'The platform may be rejecting provider requests before your code runs (JWT verification)',
    nextAction: 'On Supabase, functions check a login token by default and providers do not send one. Deploy this function with JWT verification off (the flag --no-verify-jwt, or verify_jwt = false for it in supabase/config.toml), and keep your own signature check.',
  },
  endpoint_crashing: {
    title: 'The function fails before it can answer',
    nextAction: 'Open your function logs, call the URL once, and read the first error. A missing setting or a crash at start-up is the usual cause.',
  },
  endpoint_unreachable: {
    title: 'The webhook URL cannot be reached from the internet',
    nextAction: 'Open the URL in a browser or with curl from another network. Check the address for typos, and that the function or site is deployed and not paused.',
  },
  provider_not_sending: {
    title: 'The provider may not be sending events to this URL',
    nextAction: 'In your provider dashboard, open the webhook endpoint for this mode and check that it exists, is enabled, lists the event types you need, and shows recent delivery attempts. Then send a test event from there.',
  },
  sdk_not_reporting: {
    title: 'The Signal SDK may not be reporting from your app',
    nextAction: 'Check that the Signal API key for this environment is set where the function runs, that the monitor is created at start-up, and that the webhook handler is wrapped. Then run the setup check again.',
  },
  handler_not_wrapped: {
    title: 'The handler that receives webhooks may not be wrapped by the SDK',
    nextAction: 'Wrap the function that receives the provider request with monitor.webhook (or monitor.edge) so that each delivery is reported, then trigger one event.',
  },
  quiet_traffic: {
    title: 'There may simply be no events to send right now',
    nextAction: 'Trigger an event yourself (a test payment, or the provider dashboard test button). If it appears here, nothing is broken.',
  },
  provider_endpoint_disabled: {
    title: 'The provider may have switched the endpoint off',
    nextAction: 'In your provider dashboard, check that the endpoint is still listed as active and look at its recent delivery log for errors.',
  },
  endpoint_not_in_this_mode: {
    title: 'This mode has no webhook endpoint pointing at your app',
    nextAction: 'Providers keep test and live endpoints separate. Create the endpoint in the provider dashboard for this mode (not the one you used for the other mode) and point it at your function.',
  },
  other_mode_key_used: {
    title: 'The app may be reporting to the other environment',
    nextAction: 'Check which Signal API key is set where this mode runs. A test key in the live app (or the reverse) sends everything to the other environment.',
  },
  env_var_missing: {
    title: 'A setting your function needs is not set',
    nextAction: 'Open the incident for the missing setting, set it where the function runs, and deploy or restart.',
  },
  mode_mixed: {
    title: 'Events and secrets come from different modes',
    nextAction: 'Check that the webhook signing secret and API key set in the app belong to the same mode as the endpoint that sends the events.',
  },
  wrong_signing_secret: {
    title: 'The webhook signing secret in the app may not match the endpoint',
    nextAction: 'Copy the signing secret of this exact endpoint from the provider dashboard, set it in the app (the secret differs per endpoint and per mode), and deploy or restart.',
  },
  body_modified_before_verify: {
    title: 'The request body may be changed before the signature is checked',
    nextAction: 'Verify the signature against the raw request text, before any JSON parsing, and make sure no proxy or middleware rewrites the body.',
  },
  clock_skew: {
    title: 'The server clock or a long delay may fail the signature time check',
    nextAction: 'Check that the server clock is correct, and that requests are not queued for minutes before they are verified.',
  },
  handler_throws: {
    title: 'The handler fails on every event',
    nextAction: 'Open one failed delivery here, read its error, and fix that first. A fix that works for one event usually clears them all.',
  },
  dependency_failing: {
    title: 'A service the handler depends on may be failing',
    nextAction: 'Look at which step or outside call failed in the failed deliveries (database, payment provider, email) and check that service.',
  },
  recent_change: {
    title: 'A recent deploy or settings change may have broken the handler',
    nextAction: 'Compare the time of the first failure with your last deploy or settings change, and roll back or fix that change.',
  },
} as const satisfies Record<string, HypothesisText>;

export type HypothesisId = keyof typeof TEXT;
export const HYPOTHESIS_IDS = Object.keys(TEXT) as HypothesisId[];

export interface Hypothesis {
  id: HypothesisId;
  rank: number;
  title: string;
  /** Always 'hypothesis': a guess from the evidence, never a finding. */
  basis: 'hypothesis';
  confidence: HypothesisConfidence;
  evidence: string[];
  nextAction: string;
}

export interface Diagnosis {
  scenario: DiagnosisScenario;
  summary: string;
  observed: { label: string; value: string }[];
  hypotheses: Hypothesis[];
  notes: string[];
  cannotKnow: string[];
}

interface Cand { id: HypothesisId; score: number; evidence: string[] }

const confidenceOf = (score: number): HypothesisConfidence => (score >= 70 ? 'high' : score >= 45 ? 'medium' : 'low');

/** Rank by score, ties by id (stable, testable). Same facts → same output. */
function rank(cands: readonly Cand[]): Hypothesis[] {
  return [...cands].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).map((c, i) => ({
    id: c.id, rank: i + 1, title: TEXT[c.id].title, basis: 'hypothesis', confidence: confidenceOf(c.score), evidence: c.evidence, nextAction: TEXT[c.id].nextAction,
  }));
}

const KNOWN_CODES: ReadonlySet<string> = new Set(CHECK_ERROR_CODES);
function probeEvidence(p: ProbeFacts | null): string {
  if (p === null || p.checkedAt === null) return 'No endpoint check result yet.';
  const how = p.status !== null ? `answered with status ${p.status}` : `got no answer (${p.errorCode !== null && KNOWN_CODES.has(p.errorCode) ? p.errorCode : 'unknown'})`;
  return `The endpoint check at ${p.checkedAt} ${how}.`;
}

/** What the endpoint check suggests, for the two "no events arrive" scenarios. */
function endpointCands(cls: ProbeClass, p: ProbeFacts | null): Cand[] {
  const e = [probeEvidence(p)];
  switch (cls) {
    case 'not_found': return [{ id: 'endpoint_not_found', score: 85, evidence: e }];
    case 'gateway_auth': return [{ id: 'jwt_verification_on', score: 85, evidence: [...e, 'A 401 or 403 on a plain GET is what a platform login-token check returns; your own handler could return it too.'] }];
    case 'crashing': return [{ id: 'endpoint_crashing', score: 80, evidence: e }];
    case 'unreachable': return [{ id: 'endpoint_unreachable', score: 85, evidence: e }];
    default: return [];
  }
}

const iso = (v: string | null): string => v ?? 'never';

function observedOf(f: DiagnosisFacts, cls: ProbeClass): { label: string; value: string }[] {
  return [
    { label: 'Webhooks received in this mode', value: String(f.eventsEver) },
    { label: 'Last webhook received', value: iso(f.lastEventAt) },
    { label: 'SDK last reported', value: iso(f.sdkPingAt) },
    { label: `Webhooks received in the other mode`, value: String(f.otherModeEvents) },
    { label: 'Signatures valid / invalid / not checked (7 days)', value: `${f.validSignatures} / ${f.invalidSignatures} / ${f.uncheckedSignatures}` },
    { label: 'Mode mismatches (7 days)', value: String(f.envMismatches) },
    { label: 'Runs processed / failed (7 days)', value: `${f.processed} / ${f.failed}` },
    { label: 'Endpoint check', value: cls === 'no_probe' ? 'not set up' : cls === 'pending' ? 'waiting for the first run' : cls },
  ];
}

function scenarioOf(f: DiagnosisFacts): DiagnosisScenario {
  if (f.eventsEver === 0) return f.otherModeEvents > 0 ? 'only_other_mode' : 'never_any_event';
  const last = f.lastEventAt === null ? null : Date.parse(f.lastEventAt);
  if (last !== null && Date.parse(f.now) - last > DIAGNOSIS_STOPPED_AFTER_MS) return 'events_stopped';
  if (f.invalidSignatures > 0 && f.validSignatures === 0) return 'all_signatures_invalid';
  if (f.failed > 0 && f.processed === 0) return 'all_failed';
  return 'no_problem_seen';
}

const SUMMARY: Record<DiagnosisScenario, string> = {
  only_other_mode: 'Webhooks arrive in the other mode but never in this one.',
  never_any_event: 'No webhook has ever arrived.',
  events_stopped: 'Webhooks arrived before, but none for over a day.',
  all_signatures_invalid: 'Webhooks arrive, but every signature check failed.',
  all_failed: 'Webhooks arrive, but every run ended in failure.',
  no_problem_seen: 'No delivery problem seen in the data we have.',
};

export function diagnose(f: DiagnosisFacts): Diagnosis {
  const cls = classifyProbe(f.probe);
  const scenario = scenarioOf(f);
  const cands: Cand[] = [];
  const noPing = f.sdkPingAt === null;
  const reachable = cls === 'reachable';

  switch (scenario) {
    case 'never_any_event':
      cands.push(...endpointCands(cls, f.probe));
      cands.push(
        { id: 'provider_not_sending', score: reachable ? (noPing ? 55 : 60) : 40, evidence: [reachable ? probeEvidence(f.probe) : 'No webhook has reached Signal, which cannot tell "never sent" from "sent but not reported".'] },
        noPing
          ? { id: 'sdk_not_reporting', score: 70, evidence: ['The SDK has never reported to Signal from this mode.'] }
          : { id: 'handler_not_wrapped', score: 45, evidence: [`The SDK reported at ${iso(f.sdkPingAt)}, but no webhook delivery was reported.`] },
      );
      break;
    case 'only_other_mode':
      cands.push(...endpointCands(cls, f.probe));
      cands.push(
        { id: 'endpoint_not_in_this_mode', score: reachable ? 75 : 65, evidence: [`${f.otherModeEvents} webhook(s) arrived in the other mode, none in this one.`] },
        { id: 'other_mode_key_used', score: 55, evidence: [`${f.otherModeEvents} webhook(s) arrived in the other mode, none in this one.`] },
      );
      if (f.openEnvVarMissing > 0) cands.push({ id: 'env_var_missing', score: 75, evidence: [`${f.openEnvVarMissing} setting(s) are reported missing in this environment.`] });
      break;
    case 'events_stopped':
      cands.push(...endpointCands(cls, f.probe));
      cands.push(
        { id: 'provider_endpoint_disabled', score: reachable ? 55 : 40, evidence: [`The last webhook arrived at ${iso(f.lastEventAt)}.`] },
        { id: 'quiet_traffic', score: 30, evidence: [`The last webhook arrived at ${iso(f.lastEventAt)}; ${f.eventsEver} arrived in total.`] },
      );
      if (f.openEnvVarMissing > 0) cands.push({ id: 'env_var_missing', score: 75, evidence: [`${f.openEnvVarMissing} setting(s) are reported missing in this environment.`] });
      break;
    case 'all_signatures_invalid': {
      const mixed = f.envMismatches > 0;
      const e = [`${f.invalidSignatures} invalid, ${f.validSignatures} valid signature checks in the last 7 days.`];
      if (mixed) cands.push({ id: 'mode_mixed', score: 90, evidence: [`${f.envMismatches} webhook(s) came from the other mode than this environment.`] });
      cands.push(
        { id: 'wrong_signing_secret', score: mixed ? 70 : 80, evidence: e },
        { id: 'body_modified_before_verify', score: 55, evidence: e },
        { id: 'clock_skew', score: 25, evidence: e },
      );
      break;
    }
    case 'all_failed': {
      const e = [`${f.failed} run(s) failed and none succeeded in the last 7 days.`];
      if (f.openEnvVarMissing > 0) cands.push({ id: 'env_var_missing', score: 85, evidence: [...e, `${f.openEnvVarMissing} setting(s) are reported missing in this environment.`] });
      cands.push(
        { id: 'handler_throws', score: 70, evidence: e },
        { id: 'dependency_failing', score: 45, evidence: e },
        { id: 'recent_change', score: 40, evidence: e },
      );
      break;
    }
    case 'no_problem_seen':
      break;
  }

  const notes: string[] = [];
  if (cls === 'no_probe' && (scenario === 'never_any_event' || scenario === 'only_other_mode' || scenario === 'events_stopped')) {
    notes.push('Add your webhook URL as an endpoint check to tell a missing, protected, crashing or unreachable URL apart from a provider that sends nothing.');
  }
  if (cls === 'pending') notes.push('The endpoint check has not run yet. Run it, then ask again.');
  if (cls === 'not_judged') notes.push('The endpoint check could not be judged: Signal could not fetch that address, or failed on its own side. This says nothing about your app.');

  return {
    scenario,
    summary: SUMMARY[scenario],
    observed: observedOf(f, cls),
    hypotheses: rank(cands),
    notes,
    cannotKnow: [
      'Whether your provider tried to send an event: Signal only sees what your app reports.',
      'What the endpoint does for a POST: the check is a plain GET, so a handler that answers only POST can look different.',
    ],
  };
}
