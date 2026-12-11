export interface EmailMessage {
  to: string;
  /** Fixed template only: never built from untrusted text (I10). */
  subject: string;
  text: string;
  html?: string;
  /** Extra headers (List-Unsubscribe …). Values are ours, never untrusted. */
  headers?: Readonly<Record<string, string>>;
  /** Provider-side dedupe for retries of the SAME message (same body!). */
  idempotencyKey?: string;
}

export interface EmailSendResult {
  /** Provider message id (opaque), when the provider returns one. */
  providerId: string | null;
}

export interface EmailSender {
  /** Resolves when the provider accepted the message. Rejects with EmailSendError (never leaks credentials/addresses). */
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export type EmailFailure = 'transient' | 'rate_limited' | 'permanent';

/**
 * Classified send failure. transient = network/5xx/timeout (provider outage → circuit breaker);
 * rate_limited = 429 (defer, honor Retry-After); permanent = request rejected (4xx): retry cannot succeed.
 * `message` is a fixed, scrubbed summary: no address, no key, no provider body.
 */
export class EmailSendError extends Error {
  constructor(
    readonly failure: EmailFailure,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}
