// Detector vocabulary shared by db (stores it) and worker (computes it). Defined once.
export const INCIDENT_KINDS = [
  'failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down',
  // P2.4: a processed delivery did not report a step the environment's rule requires.
  'payment_not_applied',
  // P2.5: the customer's function reported an environment variable it needs as not set (names only, never values).
  'env_var_missing',
  // P2.7: Resend reported the email event (delivered / bounced), but the app step `email_status_update` did not run or failed.
  'email_status_not_applied',
  // P3.4: a reported address looks wrong where it runs; a secret-looking name sits under a prefix that browsers receive.
  'config_url_suspect', 'env_public_secret',
  // P3.6: a CORS check found that a browser on the declared origin would be refused.
  'cors_misconfig',
  // P3.7: the declared sign-in redirect settings do not agree with each other.
  'oauth_config_inconsistent',
  // P3.1/P4.2/P4.3: judged from route counts (server errors, close to the time limit, never finished, 401/403 spike, mixed response shapes).
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent',
  // P4.4: an outside API answered differently from what the app declared it expects.
  'third_party_unexpected',
] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

export const SEVERITIES = ['low', 'medium', 'high'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Evidence = observed data. Hypothesis = explanation we infer (I11: never claim what data lack). */
export type Basis = 'evidence' | 'hypothesis';
export type Confidence = 'low' | 'medium' | 'high';

/** Kinds that auto-resolve when the event later reaches `processed`. Others: manual only (see docs/detectors.md). */
export const AUTO_RESOLVE_KINDS: readonly IncidentKind[] = ['failed', 'incomplete'];

export const SEVERITY_BY_KIND: Readonly<Record<IncidentKind, Severity>> = {
  failed: 'high', signature_invalid: 'medium', unverified: 'high', double_processed: 'high', incomplete: 'high',
  slow: 'low', env_mismatch: 'high', outbound_no_timeout: 'low', outbound_timeout: 'medium', outbound_http_error: 'medium',
  outbound_slow: 'low', monitor_down: 'high', payment_not_applied: 'high', env_var_missing: 'high',
  email_status_not_applied: 'high', config_url_suspect: 'medium', env_public_secret: 'high', cors_misconfig: 'high', oauth_config_inconsistent: 'medium',
  route_errors: 'high', route_slow: 'low', route_incomplete: 'high', auth_failure_spike: 'high', response_inconsistent: 'medium', third_party_unexpected: 'high',
};

export type EvidenceValue = string | number | boolean | null;

export interface Finding {
  kind: IncidentKind;
  /** Grouping key inside (environment, kind): provider[:event_type] or host. Bounded, scrubbed. */
  subjectKey: string;
  severity: Severity;
  basis: Basis;
  confidence: Confidence;
  /** Dedupe unit: one link per (environment, kind, linkKey) → replay never recounts. */
  linkKey: string;
  provider: string;
  /** Only for TRUSTED event identity (signature valid). */
  eventId: string | null;
  deliveryId: string | null;
  /** Server receive time of the evidence (I13) — never client time. */
  seenAt: Date;
  /** Small, scrubbed, display-only. */
  evidence: Readonly<Record<string, EvidenceValue>>;
}

export interface CallFacts {
  seq: number;
  host: string;
  status: number | null;
  ms: number;
  timeoutSet: boolean;
  outcome: string;
}

/** Everything a detector may look at. Plain data → detectors are pure + table-testable. */
export interface DeliveryFacts {
  projectId: string;
  environmentId: string;
  deliveryId: string;
  provider: string;
  eventId: string | null;
  eventType: string | null;
  signature: 'valid' | 'invalid' | 'not_checked';
  outcome: 'failed' | 'processed' | 'skipped_duplicate' | null;
  durationMs: number | null;
  errorClass: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** SDK reason code of a rejected signature. */
  rejectReason?: string | null;
  /** First step the SDK reported as failed. */
  failedStep?: { name: string; code: string | null } | null;
  /** Steps the SDK reported (name + ok only), in order. null/undefined: none reported. */
  steps?: readonly { name: string; ok: boolean }[] | null;
  /**
   * P2.4: the enabled expected-step rule that applies to this delivery's (provider, event type). Set only for a processed
   * delivery of a trusted event; undefined = no rule or rule off (an unannotated handler never alarms).
   */
  stepRule?: { id: string; steps: readonly string[]; anyOf: readonly string[] } | undefined;
  /** P2.4: some processed valid delivery of THIS event (any arrival order) satisfies `stepRule`. */
  ruleEventSatisfied?: boolean | undefined;
  synthetic: boolean;
  envMismatch: boolean;
  /** Server clock (I13). */
  firstReceivedAt: Date;
  sdkInstance: string | null;
  calls: readonly CallFacts[];
  /** Distinct non-synthetic valid deliveries of this event with outcome=processed. null: delivery has no trusted event. */
  eventProcessedDeliveries: number | null;
  /** sdk_health shows dropped telemetry for this delivery's SDK instance (or env, if instance unknown). */
  sdkDrops: boolean;
}

export interface DetectSettings {
  slowRatio: number;
  outboundSlowMs: number;
  incompleteDefaultDeadlineMs: number;
  incompleteTimeoutMultiplier: number;
  incompleteGraceMs: number;
}
