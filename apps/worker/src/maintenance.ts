// Upkeep + heartbeat of the core worker (P1.10). Each step is isolated: one failing step is logged and the others
// still run. All steps are bounded and idempotent (packages/db/src/maintenance.ts).
import {
  beat, coreStats, deferAuthDeletion, dueAccountDeletions, markAuthDeleted, purgeDeletedProjects, runRetention, sweepStaleOutbox,
  type Pool,
} from '@signal/db';
import { PermanentError, type Clock, type Logger, type MaintenanceSettings } from '@signal/shared';
import type { AuthAdmin } from './account/auth-admin';

const PURGE_PROJECTS_PER_RUN = 20;
const ACCOUNTS_PER_RUN = 50;
const OUTBOX_PER_RUN = 200;
const RETRY_BASE_MS = 60_000;
const RETRY_CAP_MS = 6 * 3_600_000;

export interface MaintenanceDeps {
  pool: Pool;
  clock: Clock;
  logger: Logger;
  settings: MaintenanceSettings;
  /** null = not configured (dev/test): deleted accounts keep their sign-in record until it is. */
  authAdmin: AuthAdmin | null;
  random?: () => number;
}

async function deleteAccounts(d: MaintenanceDeps, authAdmin: AuthAdmin): Promise<void> {
  const random = d.random ?? Math.random;
  for (const a of await dueAccountDeletions(d.pool, { now: d.clock.now(), limit: ACCOUNTS_PER_RUN })) {
    try {
      await authAdmin.deleteUser(a.userId);
      await markAuthDeleted(d.pool, a.userId, d.clock.now());
    } catch (err) {
      // Never given up: capped exponential delay with full jitter.
      const ceiling = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.min(a.attempts, 20));
      await deferAuthDeletion(d.pool, a.userId, new Date(d.clock.now().getTime() + Math.max(1000, Math.floor(random() * ceiling))));
      d.logger[err instanceof PermanentError ? 'error' : 'warn']({ err, attempts: a.attempts + 1 }, 'account deletion will be retried');
    }
  }
}

export async function runMaintenance(d: MaintenanceDeps): Promise<void> {
  const s = d.settings;
  const bounds = { batch: s.batch, maxBatches: s.maxBatches, pauseMs: s.pauseMs };
  const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      const result = await fn();
      if (result !== undefined) d.logger.info({ step: name, result }, 'maintenance');
    } catch (err) {
      d.logger.error({ err, step: name }, 'maintenance step failed');
    }
  };
  await step('accounts', async () => {
    if (d.authAdmin) await deleteAccounts(d, d.authAdmin);
    return undefined;
  });
  await step('purge', async () => {
    const r = await purgeDeletedProjects(d.pool, { ...bounds, limit: PURGE_PROJECTS_PER_RUN });
    return r.purged + r.pending > 0 ? r : undefined;
  });
  await step('outbox', async () => {
    const r = await sweepStaleOutbox(d.pool, { now: d.clock.now(), olderThanMs: s.staleOutboxMs, limit: OUTBOX_PER_RUN });
    return r.failed + r.requeued > 0 ? r : undefined;
  });
  await step('retention', async () => {
    const r = await runRetention(d.pool, { ...bounds, now: d.clock.now(), days: s.days, incidentDays: s.incidentDays });
    return Object.keys(r.deleted).length > 0 ? r : undefined;
  });
}

/** One heartbeat of the core worker, with counts for the queues it consumes. */
export async function beatCore(pool: Pool, o: { queues: readonly string[]; now: Date }): Promise<void> {
  await beat(pool, 'core', await coreStats(pool, o), o.now);
}

/** Run now and then every interval, never overlapping. Returns the stop function. */
export function every(intervalMs: number, task: () => Promise<void>, onError: (err: unknown) => void): () => void {
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    task().catch(onError).finally(() => { running = false; });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return () => { clearInterval(timer); };
}
