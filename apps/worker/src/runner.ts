import {
  claimJobs, completeJob, extendLease, failJob, reclaimExpired, releaseJob,
  type ClaimedJob, type Pool,
} from '@signal/db';
import { PermanentError, type Clock, type Logger } from '@signal/shared';

export interface JobContext {
  /** Aborted when the lease is lost or shutdown timed out: stop work, do not commit more. */
  signal: AbortSignal;
}

export type JobHandler = (job: ClaimedJob, ctx: JobContext) => Promise<void>;

/**
 * Handler: "not now, nothing is wrong with the job" (provider outage, rate limit, send cap). The job goes back to
 * pending at `until` WITHOUT burning an attempt, so waiting out an outage never dead-letters or loses work.
 */
export class DeferJob extends Error {
  constructor(readonly until: Date, reason: string) {
    super(reason);
    this.name = 'DeferJob';
  }
}

export interface QueueSpec {
  handler: JobHandler;
  /** Max jobs of this queue running at once in this process. */
  concurrency: number;
}

export interface RunnerOptions {
  pool: Pool;
  queues: Readonly<Record<string, QueueSpec>>;
  clock: Clock;
  logger: Logger;
  workerId: string;
  leaseMs: number;
  pollIntervalMs: number;
  /** Graceful stop: wait this long for in-flight jobs before aborting them. */
  shutdownTimeoutMs: number;
  backoff: { baseMs: number; capMs: number };
  random?: () => number;
}

export interface Runner {
  /** One claim round over all queues (reclaim expired, claim up to free slots, start). Returns jobs started. For tests/loop. */
  tick(): Promise<number>;
  /** Start the poll loop. */
  start(): void;
  /** Stop claiming; wait for in-flight (bounded); abort + release the rest. */
  stop(): Promise<void>;
  inflight(): number;
}

/**
 * Lease runner. DeferJob → requeue at a later time, no attempt burned. Classification: PermanentError → dead-letter at once; everything else (TransientError, unknown bug)
 * → retry with full-jitter backoff until max_attempts, then dead. Lease heartbeat every leaseMs/3; losing the lease
 * aborts the job's signal and suppresses complete/fail (fencing).
 */
export function createRunner(o: RunnerOptions): Runner {
  const random = o.random ?? Math.random;
  const running = new Set<Promise<void>>();
  const aborters = new Map<string, AbortController>();
  const inflightByQueue = new Map<string, number>();
  const state = { stopping: false };
  const isStopping = (): boolean => state.stopping;
  let loop: NodeJS.Timeout | undefined;
  let ticking: Promise<number> | undefined;

  const free = (queue: string, spec: QueueSpec): number => spec.concurrency - (inflightByQueue.get(queue) ?? 0);

  async function runJob(job: ClaimedJob, spec: QueueSpec): Promise<void> {
    const ac = new AbortController();
    aborters.set(job.id, ac);
    const st = { lost: false };
    const heartbeat = setInterval(() => {
      extendLease(o.pool, job, { leaseMs: o.leaseMs, now: o.clock.now() }).then(
        (ok) => {
          if (!ok && !st.lost) {
            st.lost = true;
            o.logger.warn({ jobId: job.id, queue: job.queue }, 'lease lost');
            ac.abort();
          }
        },
        (err: unknown) => { o.logger.warn({ err, jobId: job.id }, 'lease extend failed'); },
      );
    }, Math.max(10, Math.floor(o.leaseMs / 3)));
    try {
      await spec.handler(job, { signal: ac.signal });
      if (!st.lost && !ac.signal.aborted) {
        const ok = await completeJob(o.pool, job, o.clock.now());
        if (!ok) o.logger.warn({ jobId: job.id }, 'complete: lease lost (effects were idempotent)');
      }
    } catch (err) {
      if (err instanceof DeferJob) {
        if (!st.lost && !ac.signal.aborted) {
          const ok = await releaseJob(o.pool, job, err.until);
          o.logger.info({ jobId: job.id, queue: job.queue, until: err.until.toISOString(), reason: err.message, requeued: ok }, 'job deferred');
        }
      } else if (!st.lost && !ac.signal.aborted) {
        const permanent = err instanceof PermanentError;
        const result = await failJob(o.pool, job, { now: o.clock.now(), permanent, error: err, backoff: { ...o.backoff, random } });
        o.logger.warn({ jobId: job.id, queue: job.queue, attempts: job.attempts, result, err }, 'job failed');
      }
    } finally {
      clearInterval(heartbeat);
      aborters.delete(job.id);
    }
  }

  function launch(job: ClaimedJob, spec: QueueSpec): void {
    inflightByQueue.set(job.queue, (inflightByQueue.get(job.queue) ?? 0) + 1);
    const p = runJob(job, spec).catch((err: unknown) => {
      // runJob handles handler errors; this is DB failure while completing/failing → lease expiry + reclaim recovers.
      o.logger.error({ err, jobId: job.id }, 'job bookkeeping failed; lease expiry will reclaim');
    }).finally(() => {
      inflightByQueue.set(job.queue, (inflightByQueue.get(job.queue) ?? 1) - 1);
      running.delete(p);
    });
    running.add(p);
  }

  async function round(): Promise<number> {
    let started = 0;
    for (const [queue, spec] of Object.entries(o.queues)) {
      if (state.stopping) break;
      await reclaimExpired(o.pool, { queue, limit: 100, now: o.clock.now() });
      const slots = free(queue, spec);
      if (slots <= 0) continue;
      const jobs = await claimJobs(o.pool, { queue, limit: slots, leaseMs: o.leaseMs, workerId: o.workerId, now: o.clock.now() });
      for (const job of jobs) {
        if (isStopping()) {
          // Claimed in the instant before stop: hand back without burning an attempt.
          await releaseJob(o.pool, job, o.clock.now());
          continue;
        }
        launch(job, spec);
        started++;
      }
    }
    return started;
  }

  function tick(): Promise<number> {
    // Rounds never overlap (would over-claim past the cap).
    ticking = (ticking ?? Promise.resolve(0)).then(round, round);
    return ticking;
  }

  function schedule(): void {
    if (state.stopping) return;
    loop = setTimeout(() => {
      tick().catch((err: unknown) => { o.logger.error({ err }, 'poll round failed'); }).finally(schedule);
    }, o.pollIntervalMs);
  }

  return {
    tick,
    start() {
      schedule();
    },
    async stop() {
      state.stopping = true;
      if (loop) clearTimeout(loop);
      await ticking?.catch(() => undefined);
      const deadline = new Promise<'timeout'>((r) => setTimeout(() => { r('timeout'); }, o.shutdownTimeoutMs).unref());
      const drained = Promise.all([...running]).then(() => 'drained' as const);
      if ((await Promise.race([drained, deadline])) === 'timeout') {
        o.logger.warn({ inflight: running.size }, 'shutdown timeout: aborting in-flight jobs (leases expire → reclaimed)');
        for (const ac of aborters.values()) ac.abort();
        await Promise.race([Promise.all([...running]), new Promise((r) => setTimeout(r, 1000).unref())]);
      }
    },
    inflight: () => running.size,
  };
}
