import { randomUUID } from 'node:crypto';
import { beat, monitorStats, type Pool } from '@signal/db';
import { systemClock, type Clock, type Logger, type MonitorWorkerConfig, type WorkerConfig } from '@signal/shared';
import { createAuthAdmin } from './account/auth-admin';
import { createCoreWiring } from './core';
import { beatCore, runMaintenance } from './maintenance';
import { createMonitorScheduler } from './monitor/wiring';
import { createRunner } from './runner';
import { sweepIncomplete } from './sweeper';

// One-shot "tick" for hosts that cannot keep a process running (serverless): a scheduler calls it about once a minute.
// Same wiring, same queue, same leases as the long-running processes. Safe for retry, overlap and a killed tick: jobs and
// monitors are claimed with a lease (SKIP LOCKED), a tick that dies leaves leases that expire and are reclaimed, and
// every upkeep step is idempotent and bounded. A missed tick means delay, never loss.

const IDLE_POLL_MS = 25;
const TICK_MS = 60_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Upkeep without a timer: due when the current minute falls on the maintenance interval. Assumes about one tick a minute;
 * a missed one postpones upkeep by one interval.
 */
export function maintenanceDue(now: Date, intervalMs: number): boolean {
  const everyTicks = Math.max(1, Math.round(intervalMs / TICK_MS));
  return Math.floor(now.getTime() / TICK_MS) % everyTicks === 0;
}

export interface CoreTickResult {
  rounds: number;
  jobsStarted: number;
  upkeepFailures: number;
  maintenanceRan: boolean;
  elapsedMs: number;
}

export async function runCoreTick(d: { config: WorkerConfig; pool: Pool; logger: Logger; clock?: Clock }): Promise<CoreTickResult> {
  const { config, pool, logger } = d;
  const clock = d.clock ?? systemClock;
  const began = Date.now();
  const deadline = began + config.tickBudgetMs;
  const { queues, detectCtx } = createCoreWiring({ config, pool, logger });
  const runner = createRunner({
    pool, clock, logger, workerId: `tick:${randomUUID().slice(0, 8)}`, leaseMs: config.leaseMs, pollIntervalMs: config.pollIntervalMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs, backoff: { baseMs: config.backoffBaseMs, capMs: config.backoffCapMs }, queues,
  });
  let rounds = 0;
  let jobsStarted = 0;
  try {
    // Claim, wait for those jobs, claim again (a finished job may enqueue the next: detect → alert → mail). Stop at the first empty round or the budget.
    while (Date.now() < deadline) {
      const started = await runner.tick();
      rounds += 1;
      jobsStarted += started;
      if (started === 0) break;
      while (runner.inflight() > 0 && Date.now() < deadline) await sleep(IDLE_POLL_MS);
    }
  } finally {
    await runner.stop(); // waits for the rest (bounded), then aborts them: their leases expire and they are reclaimed
  }

  let upkeepFailures = 0;
  const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      upkeepFailures += 1;
      logger.error({ err, step: name }, 'tick upkeep step failed');
    }
  };
  await step('sweep', () => sweepIncomplete(pool, {
    ctx: detectCtx(), batch: config.sweepBatch, maxBatches: config.sweepMaxBatches, maxAgeMs: config.sweepMaxAgeMs, logger,
    readinessDelayMs: config.readiness.debounceMs,
  }));
  const maintenanceRan = maintenanceDue(clock.now(), config.maintenance.intervalMs);
  if (maintenanceRan) {
    const authAdmin = config.authAdmin ? createAuthAdmin(config.authAdmin) : null;
    await step('maintenance', () => runMaintenance({ pool, clock, logger, settings: config.maintenance, authAdmin }));
  }
  await step('heartbeat', () => beatCore(pool, { queues: Object.keys(queues), now: clock.now() }));
  return { rounds, jobsStarted, upkeepFailures, maintenanceRan, elapsedMs: Date.now() - began };
}

export interface MonitorTickResult {
  rounds: number;
  checksStarted: number;
  elapsedMs: number;
}

export async function runMonitorTick(d: { config: MonitorWorkerConfig; pool: Pool; logger: Logger; clock?: Clock }): Promise<MonitorTickResult> {
  const { config, pool, logger } = d;
  const clock = d.clock ?? systemClock;
  const began = Date.now();
  const deadline = began + config.tickBudgetMs; // no new checks after this; running ones end within their own timeouts
  const scheduler = createMonitorScheduler({ config, pool, logger, clock, workerId: `tick:${randomUUID().slice(0, 8)}` });
  let rounds = 0;
  let checksStarted = 0;
  try {
    while (Date.now() < deadline) {
      const started = await scheduler.tick();
      rounds += 1;
      checksStarted += started;
      if (started === 0) break;
      await scheduler.idle();
    }
  } finally {
    await scheduler.stop();
  }
  try {
    await beat(pool, 'monitor', await monitorStats(pool, clock.now()), clock.now());
  } catch (err) {
    logger.error({ err }, 'heartbeat failed');
  }
  return { rounds, checksStarted, elapsedMs: Date.now() - began };
}
