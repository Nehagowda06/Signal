/**
 * Per-target-host concurrency cap, shared by ALL projects in this process (we must not be a DDoS reflector: 100
 * monitors on one host from different tenants still make at most `perHost` simultaneous requests to it).
 * Waiters are bounded by `waitMs`; on expiry acquire() returns null (caller records an internal `target_busy`, never a
 * customer-facing failure). FIFO per host.
 */
export class HostLimiter {
  private readonly hosts = new Map<string, { active: number; queue: ((release: (() => void) | null) => void)[] }>();

  constructor(private readonly perHost: number) {}

  acquire(host: string, waitMs: number): Promise<(() => void) | null> {
    let h = this.hosts.get(host);
    if (!h) {
      h = { active: 0, queue: [] };
      this.hosts.set(host, h);
    }
    const state = h;
    if (state.active < this.perHost) {
      state.active++;
      return Promise.resolve(this.releaser(host));
    }
    return new Promise((ok) => {
      const waiter = (release: (() => void) | null): void => { clearTimeout(timer); ok(release); };
      const timer = setTimeout(() => {
        const i = state.queue.indexOf(waiter);
        if (i >= 0) state.queue.splice(i, 1);
        ok(null);
      }, waitMs);
      state.queue.push(waiter);
    });
  }

  /** Hosts with work in flight or waiting (test/metrics). */
  get size(): number {
    return this.hosts.size;
  }

  active(host: string): number {
    return this.hosts.get(host)?.active ?? 0;
  }

  private releaser(host: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const h = this.hosts.get(host);
      if (!h) return;
      const next = h.queue.shift();
      if (next) {
        next(this.releaser(host)); // slot handed over, active unchanged
      } else if (--h.active <= 0) {
        this.hosts.delete(host);
      }
    };
  }
}
