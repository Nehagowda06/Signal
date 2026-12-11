import { LIMITS, retryAfterMs } from './util';

export interface TransportDeps {
  endpoint: string;
  apiKey: string;
  instance: string;
  fetch: () => typeof fetch;
  now: () => number;
  wall: () => number;
  random: () => number;
  requestMs: number;
  flushMs: number;
  maxRecords: number;
  maxBytes: number;
  maxInFlight: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  maxRetryAfterMs: number;
  warn: (cls: string, message: string) => void;
  fault: (err: unknown) => void;
}

interface Item {
  json: string;
  bytes: number;
  attempts: number;
}

export interface TransportStats {
  sent: number;
  dropped: number;
  retried: number;
  rejected: number;
  lastErrorCode: string | undefined;
}

const encoder = new TextEncoder();
const AUTH_PAUSE_MS = 60_000;
const MAX_RECORD_BYTES = 16_384;

/**
 * Bounded buffer + bounded retries. Nothing here may throw into the host: every public method catches.
 * Memory bound: maxRecords/maxBytes in the buffer (overflow drops OLDEST, counted) + maxInFlight × one batch.
 */
export class Transport {
  readonly stats: TransportStats = { sent: 0, dropped: 0, retried: 0, rejected: 0, lastErrorCode: undefined };
  private buffer: Item[] = [];
  private bufferBytes = 0;
  private readonly inFlight = new Set<Promise<void>>();
  private inFlightRecords = 0;
  private backoffUntil = 0;
  private pausedUntil = 0;
  private wake: ReturnType<typeof setTimeout> | undefined;
  private acked = { dropped: 0, retried: 0, code: undefined as string | undefined };

  constructor(private readonly d: TransportDeps) {}

  private get running(): number {
    return this.inFlight.size;
  }

  get pending(): number {
    return this.buffer.length + this.inFlightRecords;
  }

  /** Send what is buffered now (no waiting). Never throws. */
  kick(): void {
    this.pump();
  }

  /** Queue one record (sent with the next flush/kick, or when a full batch is waiting). Never throws; overflow drops the oldest. */
  enqueue(record: object): void {
    try {
      if (this.d.now() < this.pausedUntil) {
        this.drop(1, 'auth_paused');
        return;
      }
      const json = JSON.stringify(record);
      const bytes = encoder.encode(json).length;
      if (bytes > MAX_RECORD_BYTES) {
        this.drop(1, 'record_too_large');
        return;
      }
      this.buffer.push({ json, bytes, attempts: 0 });
      this.bufferBytes += bytes;
      this.trim();
      if (this.buffer.length >= LIMITS.maxBatch) this.pump();
    } catch (err) {
      this.drop(1, 'enqueue_failed');
      this.d.fault(err);
    }
  }

  /** Drain within a time budget. Never rejects. */
  async flush(budgetMs: number = this.d.flushMs): Promise<void> {
    try {
      const deadline = this.d.now() + budgetMs;
      this.pump();
      while (this.pending > 0) {
        const remaining = deadline - this.d.now();
        if (remaining <= 0) break;
        if (this.inFlight.size === 0) {
          // Nothing running: either backing off, or stopped (auth pause).
          const wait = this.backoffUntil - this.d.now();
          if (this.buffer.length === 0 || wait >= remaining) break;
          if (wait > 0) await delay(wait + 1); // +1: timers may fire a hair early vs the monotonic clock
          this.pump();
          if (this.running === 0 && this.d.now() >= this.backoffUntil) break; // not backing off yet nothing started: stop, never spin
          continue;
        }
        await Promise.race([Promise.race([...this.inFlight]), delay(remaining)]);
      }
    } catch (err) {
      this.d.fault(err);
    }
  }

  private trim(): void {
    let dropped = 0;
    while (this.buffer.length > this.d.maxRecords || this.bufferBytes > this.d.maxBytes) {
      const old = this.buffer.shift();
      if (!old) break;
      this.bufferBytes -= old.bytes;
      dropped++;
    }
    if (dropped > 0) this.drop(dropped, 'buffer_overflow');
  }

  private drop(n: number, code: string): void {
    this.stats.dropped += n;
    this.stats.lastErrorCode = code;
    if (code === 'buffer_overflow') this.d.warn('overflow', 'buffer full: dropping oldest telemetry (counted in sdk_health)');
  }

  private pump(): void {
    try {
      while (this.inFlight.size < this.d.maxInFlight && this.buffer.length > 0 && this.d.now() >= this.backoffUntil) {
        const items = this.take();
        this.inFlightRecords += items.length;
        const p = this.runBatch(items);
        this.inFlight.add(p);
        void p.then(() => {
          this.inFlightRecords -= items.length;
          this.inFlight.delete(p);
          this.pump();
        });
      }
      if (this.buffer.length > 0 && this.inFlight.size === 0 && this.wake === undefined) this.scheduleWake();
    } catch (err) {
      this.d.fault(err);
    }
  }

  /** Never rejects: a bug in send() costs the batch (counted), not the host. */
  private async runBatch(items: Item[]): Promise<void> {
    try {
      await this.send(items);
    } catch (err) {
      this.d.fault(err);
      this.drop(items.length, 'send_failed');
    }
  }

  private scheduleWake(): void {
    const ms = this.backoffUntil - this.d.now();
    if (ms <= 0) return;
    const t = setTimeout(() => {
      this.wake = undefined;
      this.pump();
    }, ms);
    (t as unknown as { unref?: () => void }).unref?.(); // never keep a Node process alive for telemetry
    this.wake = t;
  }

  private take(): Item[] {
    const items: Item[] = [];
    let bytes = 0;
    // Leave room for the sdk_health record appended to every batch.
    while (this.buffer.length > 0 && items.length < LIMITS.maxBatch - 1) {
      const next = this.buffer[0];
      if (!next || (items.length > 0 && bytes + next.bytes > LIMITS.maxBodyBytes)) break;
      this.buffer.shift();
      this.bufferBytes -= next.bytes;
      bytes += next.bytes;
      items.push(next);
    }
    return items;
  }

  private healthJson(): { json: string; snapshot: { dropped: number; retried: number; code: string | undefined } } | undefined {
    const { dropped, retried, lastErrorCode: code } = this.stats;
    if (dropped === this.acked.dropped && retried === this.acked.retried && code === this.acked.code) return undefined;
    const rec: Record<string, unknown> = { kind: 'sdk_health', sdk_instance: this.d.instance, dropped, retried };
    if (code !== undefined) rec.last_error_code = code;
    return { json: JSON.stringify(rec), snapshot: { dropped, retried, code } };
  }

  private async send(items: Item[]): Promise<void> {
    const health = this.healthJson();
    const parts = items.map((i) => i.json);
    if (health) parts.push(health.json);
    const body = `{"records":[${parts.join(',')}]}`;
    const ctrl = new AbortController();
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      ctrl.abort();
    }, this.d.requestMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    let res: Response;
    try {
      res = await this.d.fetch()(this.d.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.d.apiKey}` },
        body,
        signal: ctrl.signal,
        redirect: 'error', // never follow a redirect with the key attached
      });
    } catch {
      clearTimeout(timer);
      this.retryable(items, state.timedOut ? 'timeout' : 'network', undefined);
      return;
    }
    clearTimeout(timer);
    const status = res.status;
    if (status >= 200 && status < 300) {
      this.stats.sent += items.length;
      if (health) this.acked = health.snapshot;
      await this.readResults(res);
      return;
    }
    await cancelBody(res);
    if (status === 429 || status >= 500) {
      this.retryable(items, `http_${status}`, retryAfterMs(res.headers.get('retry-after'), this.d.wall()));
      return;
    }
    // Permanent: retrying cannot succeed. Drop + count; key problems pause sending so we do not hammer.
    this.drop(items.length, `http_${status}`);
    if (status === 401 || status === 403) {
      this.pausedUntil = this.d.now() + AUTH_PAUSE_MS;
      this.d.warn('auth', 'ingest rejected the API key (401/403): telemetry paused for 60s, host app unaffected');
    } else if (status === 404) {
      this.d.warn('http_404', 'ingest URL not found (404): check ingestUrl');
    } else {
      this.d.warn(`http_${status}`, `ingest refused a batch (HTTP ${status}); dropped, not retried`);
    }
  }

  /** Per-record server rejections (202 with rejected results): counted, never retried. Malformed body = ignore. */
  private async readResults(res: Response): Promise<void> {
    try {
      const len = Number(res.headers.get('content-length') ?? '0');
      if (len > 65_536) {
        await cancelBody(res);
        return;
      }
      const text = await res.text();
      if (text.length > 65_536) return;
      const j: unknown = JSON.parse(text);
      const results = (j as { results?: unknown }).results;
      if (Array.isArray(results)) {
        const bad = results.filter((r) => (r as { status?: unknown } | null)?.status === 'rejected').length;
        if (bad > 0) {
          this.stats.rejected += bad;
          this.drop(bad, 'server_rejected');
          this.d.warn('rejected', 'ingest rejected some records as invalid (counted); upgrade the SDK if this persists');
        }
      }
    } catch {
      // 2xx with a malformed/partial body: the batch WAS accepted, nothing to learn from the body.
    }
  }

  private retryable(items: Item[], code: string, retryAfter: number | undefined): void {
    this.stats.lastErrorCode = code;
    const keep: Item[] = [];
    for (const it of items) {
      it.attempts++;
      if (it.attempts >= this.d.maxAttempts) this.drop(1, 'retries_exhausted');
      else keep.push(it);
    }
    if (keep.length > 0) {
      this.stats.retried += keep.length;
      this.buffer.unshift(...keep); // order kept; trim() may drop the oldest if new records arrived meanwhile
      this.bufferBytes += keep.reduce((n, i) => n + i.bytes, 0);
      this.trim();
    }
    const maxAttempt = keep.reduce((m, i) => Math.max(m, i.attempts), 1);
    const jitter = this.d.random() * Math.min(this.d.backoffCapMs, this.d.backoffBaseMs * 2 ** maxAttempt); // full jitter
    const wait = retryAfter === undefined ? jitter : Math.max(jitter, Math.min(retryAfter, this.d.maxRetryAfterMs));
    this.backoffUntil = Math.max(this.backoffUntil, this.d.now() + wait);
    this.d.warn(code, `ingest unavailable (${code}); retrying with backoff, host app unaffected`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as unknown as { unref?: () => void }).unref?.();
  });
}

async function cancelBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // body already consumed / locked: nothing to release
  }
}
