// Provider policy table (P1.5). Numbers come ONLY from provider docs; no documented number → null (never guess).
// null timeout → `slow` detector off for that provider; `incomplete` falls back to the labeled config default.
export interface ProviderPolicy {
  /** Documented time the provider waits for our 2xx. null = not documented. */
  readonly timeoutMs: number | null;
  readonly source: string;
  readonly verifiedOn: string;
  readonly note?: string;
}

export const PROVIDER_POLICIES = {
  github: {
    timeoutMs: 10_000,
    source: 'https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks',
    verifiedOn: '2026-12-10',
    note: '"respond with a 2XX response within 10 seconds"',
  },
  resend: {
    timeoutMs: 30_000,
    source: 'https://docs.svix.com/retries',
    verifiedOn: '2026-12-10',
    note: 'Resend webhooks are delivered via Svix: 30 s per Svix docs. Resend publishes no own figure.',
  },
  stripe: {
    timeoutMs: null,
    source: 'https://docs.stripe.com/webhooks',
    verifiedOn: '2026-12-10',
    note: 'Docs say "quickly return 2xx" and list "timed out" as a failure but give NO number.',
  },
} as const satisfies Record<string, ProviderPolicy>;

export type KnownProvider = keyof typeof PROVIDER_POLICIES;

const isKnown = (p: string): p is KnownProvider => Object.hasOwn(PROVIDER_POLICIES, p);

/** Documented timeout for a provider id (`custom:*` and unknown → null). */
export function providerTimeoutMs(provider: string): number | null {
  return isKnown(provider) ? PROVIDER_POLICIES[provider].timeoutMs : null;
}

export interface DeadlineSettings {
  /** Used when the provider has no documented timeout. */
  incompleteDefaultDeadlineMs: number;
  /** deadline = documented timeout × multiplier (handler may outlive the provider's wait). */
  incompleteTimeoutMultiplier: number;
  /** Added on top: telemetry delay + SDK retry window. */
  incompleteGraceMs: number;
}

/** Age (server clock) after which an unfinished delivery is an `incomplete` candidate. Per provider. */
export function incompleteDeadlineMs(provider: string, s: DeadlineSettings): number {
  const t = providerTimeoutMs(provider);
  const base = t === null ? s.incompleteDefaultDeadlineMs : Math.round(t * s.incompleteTimeoutMultiplier);
  return base + s.incompleteGraceMs;
}
