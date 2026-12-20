import type { EvidenceValue, IncidentKind } from './detect';
import type { FixCode } from './fix-catalog';
import { scrubText } from './redact';
import { SIG_TEXT, WEBHOOK_VERIFICATION_ERROR } from './sig-patterns';

// Classifier (P1.8): (kind, evidence) → ONE FixCode. Pure, deterministic. Rules:
//  - Pattern rules only for text of errors the customer's handler reported (kind `failed`); each pattern is traced to a
//    public source below. A message we have no verified pattern for is NOT guessed: PROC_UNHANDLED (generic hint).
//  - Every other kind maps by kind alone (the detector already established it from evidence).
//  - Input is re-scrubbed + length-bounded here (server-authoritative, I3); patterns are linear (no nested quantifiers).

export interface Classification {
  code: FixCode;
  via: 'pattern' | 'kind';
  /** Pattern id, for tests/diagnostics only. Never shown to users. */
  patternId: string | null;
}

interface TextPattern {
  id: string;
  code: FixCode;
  /** Matched against the error type (class) alone. */
  cls?: RegExp;
  /** Matched against error code + message. */
  text?: RegExp;
  /** When set, the error type must ALSO match (wording too common to trust alone). */
  alsoCls?: RegExp;
  /** Where the wording comes from (verified 2026-12-10; header patterns 2026-12-11). */
  source: string;
}

// ORDER MATTERS: specific causes first, the generic "signature failed" last.
export const FAILED_PATTERNS: readonly TextPattern[] = [
  {
    id: 'stripe_missing_header', code: 'SIG_MISSING_HEADER', text: SIG_TEXT.stripeMissingHeader,
    source: 'stripe-node src/Webhooks.ts: "No stripe-signature header value was provided." / "Unable to extract timestamp and signatures from header"',
  },
  {
    id: 'standardwebhooks_headers', code: 'SIG_MISSING_HEADER', text: SIG_TEXT.standardHeaders, alsoCls: WEBHOOK_VERIFICATION_ERROR,
    source: 'standard-webhooks libraries/javascript/src/index.ts (used by Svix/Resend): WebhookVerificationError "Missing required headers" / "Invalid Signature Headers"',
  },
  {
    id: 'stripe_body_not_raw', code: 'SIG_BODY_NOT_RAW', text: SIG_TEXT.bodyNotRaw,
    source: 'stripe-node: "Webhook payload must be provided as a string or a Buffer instance representing the _raw_ request body. Payload was provided as a parsed JavaScript object instead."',
  },
  {
    id: 'timestamp_tolerance', code: 'SIG_TIMESTAMP_TOLERANCE', text: SIG_TEXT.timestampTolerance,
    source: 'stripe-node Webhooks.ts failure reason `timestamp_outside_tolerance` (message: "Timestamp outside the tolerance zone"); default tolerance 300 s',
  },
  {
    id: 'svix_timestamp', code: 'SIG_TIMESTAMP_TOLERANCE', text: SIG_TEXT.svixTimestamp,
    source: 'Svix Ruby verifier (webhook.rb): "Message timestamp too old" / "Message timestamp too new" (5 min); svix-rust: "signature timestamp too old". JS SDK delegates to standardwebhooks (source not read)',
  },
  {
    id: 'stripe_no_match', code: 'SIG_INVALID', text: /no signatures found matching the expected signature/i,
    source: 'docs.stripe.com/webhooks/signature: "No signatures found matching the expected signature for payload."',
  },
  {
    id: 'stripe_docs_generic', code: 'SIG_INVALID', text: /webhook signature verification failed/i,
    source: 'docs.stripe.com/webhooks/signature: "Webhook signature verification failed. Err: ..."',
  },
  {
    id: 'verification_error_class', code: 'SIG_INVALID', cls: /(?:signature|webhook)verificationerror$/i,
    source: 'Stripe SDKs throw SignatureVerificationError; Svix throws WebhookVerificationError',
  },
];

/** Safe slice: input is already scrubbed upstream, but bound it again so a pattern never sees more than this. */
const bound = (v: EvidenceValue | undefined, max: number): string => (typeof v === 'string' ? scrubText(v, max) : '');

/** A database step reported through ctx.db: its code names the failure (`db_error[:<pg code>]` | `db_zero_rows`). */
function dbStepClassification(evidence: Readonly<Record<string, EvidenceValue>>): Classification | null {
  const stepCode = bound(evidence['step_code'], 64);
  if (/^db_error(?::|$)/.test(stepCode)) return { code: 'PROC_DB_ERROR', via: 'kind', patternId: null };
  if (stepCode === 'db_zero_rows') return { code: 'PROC_DB_ZERO_ROWS', via: 'kind', patternId: null };
  return null;
}

export function classifyFailure(evidence: Readonly<Record<string, EvidenceValue>>): Classification {
  const cls = bound(evidence['error_class'], 80);
  const text = `${bound(evidence['error_code'], 80)} ${bound(evidence['error_message'], 200)}`;
  for (const p of FAILED_PATTERNS) {
    if (p.alsoCls !== undefined && !p.alsoCls.test(cls)) continue;
    if ((p.text !== undefined && p.text.test(text)) || (p.cls !== undefined && p.cls.test(cls))) return { code: p.code, via: 'pattern', patternId: p.id };
  }
  const db = dbStepClassification(evidence);
  if (db !== null) return db;
  const step = bound(evidence['failed_step'], 64);
  return { code: step === '' ? 'PROC_UNHANDLED' : 'PROC_STEP_FAILED', via: 'kind', patternId: null };
}

/** Signature failures whose cause is visible in the verifier's own error. */
// A Map: `reason` is customer data, so an object lookup could hit Object.prototype (`constructor`).
const REJECT_CODES: ReadonlyMap<string, FixCode> = new Map<string, FixCode>([
  ['sig_missing_header', 'SIG_MISSING_HEADER'],
  ['sig_body_not_raw', 'SIG_BODY_NOT_RAW'],
  ['sig_timestamp_tolerance', 'SIG_TIMESTAMP_TOLERANCE'],
]);

/** Monitor check → code. `result` = check class, `error` = stored error_code. Exhaustive over CHECK_ERROR_CODES (tested). */
export function classifyMonitorCheck(i: { result: string | null; error: string | null }): FixCode {
  if (i.result === 'blocked_target') return 'MON_BLOCKED';
  if (i.result === 'internal_error') return 'MON_INTERNAL';
  // A CORS answer has its own advice; anything else (unreachable, TLS …) is the same as for any monitored address.
  const cors = CORS_CODE.get(String(i.error));
  if (cors !== undefined) return cors;
  switch (i.error) {
    case 'status_mismatch': return 'MON_DOWN_STATUS';
    case 'slow': return 'MON_SLOW';
    case 'assertion_failed': return 'MON_ASSERT_FAIL';
    case 'dns_fail': return 'MON_DNS';
    case 'tls_fail': return 'MON_TLS';
    case 'connect_fail':
    case 'timeout': return 'MON_UNREACHABLE';
    case 'too_large':
    case 'too_many_redirects':
    case 'bad_json': return 'MON_RESPONSE';
    case 'blocked_target': return 'MON_BLOCKED';
    case 'dns_unavailable':
    case 'target_busy':
    case 'internal_error': return 'MON_INTERNAL';
    default: return 'MON_FAILED';
  }
}

const BY_KIND: Readonly<Record<Exclude<IncidentKind, 'failed' | 'monitor_down' | 'cors_misconfig' | 'signature_invalid' | 'payment_not_applied' | 'email_status_not_applied' | 'third_party_unexpected'>, FixCode>> = {
  env_var_missing: 'ENV_VAR_MISSING',
  env_public_secret: 'ENV_PUBLIC_PREFIX_SECRET',
  config_url_suspect: 'ENV_URL_SUSPECT',
  oauth_config_inconsistent: 'ENV_OAUTH_MISMATCH',
  route_errors: 'PROC_ROUTE_ERRORS', route_slow: 'PROC_ROUTE_SLOW', route_incomplete: 'PROC_ROUTE_INCOMPLETE', auth_failure_spike: 'PROC_AUTH_SPIKE', response_inconsistent: 'PROC_RESPONSE_SHAPE',
  unverified: 'SIG_UNVERIFIED',
  double_processed: 'DUP_DOUBLE_PROCESSED',
  incomplete: 'PROC_INCOMPLETE',
  slow: 'PROC_SLOW',
  env_mismatch: 'ENV_MODE_MISMATCH',
  outbound_no_timeout: 'NET_NO_TIMEOUT',
  outbound_timeout: 'NET_TIMEOUT',
  outbound_http_error: 'NET_HTTP_ERROR',
  outbound_slow: 'NET_SLOW',
};

const CORS_CODE: ReadonlyMap<string, FixCode> = new Map<string, FixCode>([
  ['cors_preflight_failed', 'NET_CORS_PREFLIGHT'], ['cors_no_allow_origin', 'NET_CORS_ORIGIN'], ['cors_origin_mismatch', 'NET_CORS_ORIGIN'],
  ['cors_wildcard_credentials', 'NET_CORS_CREDENTIALS'], ['cors_no_credentials', 'NET_CORS_CREDENTIALS'], ['cors_method', 'NET_CORS_ALLOW'], ['cors_header', 'NET_CORS_ALLOW'],
]);

export function classifyIncident(i: { kind: IncidentKind; evidence: Readonly<Record<string, EvidenceValue>> }): Classification {
  if (i.kind === 'failed') return classifyFailure(i.evidence);
  if (i.kind === 'third_party_unexpected') return { code: i.evidence['content_class'] === 'html' ? 'NET_HTML_REPLY' : 'NET_UNEXPECTED_REPLY', via: 'kind', patternId: null };
  if (i.kind === 'signature_invalid') {
    const reason = i.evidence['reason'];
    return { code: (typeof reason === 'string' ? REJECT_CODES.get(reason) : undefined) ?? 'SIG_INVALID', via: 'kind', patternId: null };
  }
  // A failed ctx.db step is the more specific cause (RLS, zero rows); otherwise the generic missing-step guidance.
  if (i.kind === 'payment_not_applied' || i.kind === 'email_status_not_applied') return dbStepClassification(i.evidence) ?? { code: 'PROC_STEP_MISSING', via: 'kind', patternId: null };
  if (i.kind === 'monitor_down' || i.kind === 'cors_misconfig') {
    const str = (v: EvidenceValue | undefined): string | null => (typeof v === 'string' ? scrubText(v, 40) : null);
    return { code: classifyMonitorCheck({ result: str(i.evidence['last_result']), error: str(i.evidence['last_error']) }), via: 'kind', patternId: null };
  }
  return { code: BY_KIND[i.kind], via: 'kind', patternId: null };
}
