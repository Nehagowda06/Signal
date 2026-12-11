/**
 * Circuit breaker for the email provider. closed → (threshold consecutive failures) → open for openMs → one probe
 * (half-open) → success closes, failure re-opens. While open, mail jobs are DEFERRED (queued, no attempt burned):
 * an outage never loses or dead-letters an alert. Per process (each worker trips on its own evidence).
 * Time is a parameter (fake clocks).
 */
export type Gate = { allowed: true } | { allowed: false; until: number };

export class CircuitBreaker {
  private failures = 0;
  private openUntil = 0;
  private probing = false;

  constructor(
    private readonly threshold: number,
    private readonly openMs: number,
    private readonly probeWaitMs = 5000,
  ) {}

  /** Ask before a send. Every allowed call MUST end in success(), failure() or release(). */
  tryAcquire(nowMs: number): Gate {
    if (this.failures < this.threshold) return { allowed: true };
    if (nowMs < this.openUntil) return { allowed: false, until: this.openUntil };
    if (this.probing) return { allowed: false, until: nowMs + this.probeWaitMs };
    this.probing = true;
    return { allowed: true };
  }

  success(): void {
    this.failures = 0;
    this.probing = false;
  }

  failure(nowMs: number): void {
    this.failures += 1;
    this.probing = false;
    if (this.failures >= this.threshold) this.openUntil = nowMs + this.openMs;
  }

  /** Neutral outcome (rate limited, local bug): says nothing about provider health. */
  release(): void {
    this.probing = false;
  }

  get isOpen(): boolean {
    return this.failures >= this.threshold;
  }
}
