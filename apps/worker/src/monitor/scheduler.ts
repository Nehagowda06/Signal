import { claimDueMonitors, reapExpiredLeases, recordCheck, type CheckOutcome, type DueMonitor, type Pool } from '@signal/db';
import type { Clock, Logger } from '@signal/shared';
import { runCheck } from './check';
import { HostLimiter } from './host-limiter';
import type { SafeFetch } from './safe-fetch';

export interface SchedulerOptions {
  pool: Pool;
  clock: Clock;
  logger: Logger;
  fetcher: SafeFetch;
  workerId: string;
  pollIntervalMs: number;
  leaseMs: number;
  claimBatch: number;
  concurrency: number;
  perHostConcurrency: number;
  hostWaitMs: number;
  maxClaims: number;
  /** Graceful stop: wait this long for in-flight checks (their leases expire and the reaper re-runs them otherwise). */
  shutdownTimeoutMs: number;
}

export interface Scheduler {
  /** One round: reap expired leases, claim up to the free slots, start the checks. Returns monitors started. */
  tick(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
  /** Resolves when nothing is in flight (tests). */
  idle(): Promise<void>;
  readonly inflight: number;
}

const NEUTRAL_BUSY: CheckOutcome = { class: 'internal_error', status: null, ms: null, errorCode: 'target_busy', bytes: null, assertions: [] };
const NEUTRAL_INTERNAL: CheckOutcome = { class: 'internal_error', status: null, ms: null, errorCode: 'internal_error', bytes: null, assertions: [] };

/**
 * Scheduler of the monitor process. Claim = lease + next_run_at moved by one jittered interval in the SAME statement
 * (no catch-up burst after downtime; two schedulers never get the same monitor). Result = fenced write (recordCheck).
 * Safe for crash/duplicate/retry: crash mid-check → lease expires → reaper makes it due ONCE more (bounded by maxClaims,
 * then it keeps its normal schedule); a late duplicate result fails the fence and is dropped; a failed record is
 * logged and the lease expiry covers it. Concurrency: global cap here, per-target-host cap in HostLimiter.
 */
export function createScheduler(o: SchedulerOptions): Scheduler {
  const hosts = new HostLimiter(o.perHostConcurrency);
  const running = new Set<Promise<void>>();
  let loop: Promise<void> | undefined;
  let stopping = false;
  let wake: (() => void) | undefined;

  async function one(m: DueMonitor): Promise<void> {
    let outcome: CheckOutcome;
    const release = await hosts.acquire(m.host, o.hostWaitMs);
    if (release === null) {
      outcome = NEUTRAL_BUSY;
    } else {
      try {
        outcome = await runCheck(m, o.fetcher);
      } catch (err) {
        o.logger.error({ err, monitorId: m.id }, 'monitor check crashed'); // a bug: OUR fault, never the customer's
        outcome = NEUTRAL_INTERNAL;
      } finally {
        release();
      }
    }
    try {
      const r = await recordCheck(o.pool, m, outcome, o.clock.now());
      if (r === 'stale') o.logger.info({ monitorId: m.id }, 'monitor result dropped (lease lost or config changed)');
    } catch (err) {
      o.logger.error({ err, monitorId: m.id }, 'monitor result not recorded; lease expiry will re-run it');
    }
  }

  async function tick(): Promise<number> {
    const now = o.clock.now();
    try {
      const reaped = await reapExpiredLeases(o.pool, { now, maxClaims: o.maxClaims });
      if (reaped.rerun + reaped.abandoned > 0) o.logger.warn(reaped, 'monitor leases expired');
    } catch (err) {
      o.logger.error({ err }, 'monitor lease reaper failed');
    }
    const free = o.concurrency - running.size;
    if (free <= 0 || stopping) return 0;
    const due = await claimDueMonitors(o.pool, { now, limit: Math.min(free, o.claimBatch), leaseMs: o.leaseMs, workerId: o.workerId });
    for (const m of due) {
      const p = one(m).finally(() => { running.delete(p); });
      running.add(p);
    }
    return due.length;
  }

  async function run(): Promise<void> {
    while (!stopping) {
      let started = 0;
      try {
        started = await tick();
      } catch (err) {
        o.logger.error({ err }, 'monitor tick failed'); // DB down: back off by the poll interval, nothing was claimed
      }
      if (started >= o.claimBatch) continue; // more may be due right now
      await new Promise<void>((ok) => {
        const t = setTimeout(ok, o.pollIntervalMs);
        wake = () => { clearTimeout(t); ok(); };
      });
    }
  }

  return {
    tick,
    start() {
      if (loop) return;
      loop = run();
    },
    async stop() {
      stopping = true;
      wake?.();
      await loop;
      const grace = new Promise<void>((ok) => { setTimeout(ok, o.shutdownTimeoutMs).unref(); });
      await Promise.race([Promise.allSettled([...running]), grace]);
    },
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    get inflight() {
      return running.size;
    },
  };
}
