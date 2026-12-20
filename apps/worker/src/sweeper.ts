import { findIncompleteCandidates, sweepRequests, type Pool, type SweepCandidate } from '@signal/db';
import { incompleteDeadlineMs, PROVIDER_POLICIES, type DeadlineSettings, type Logger } from '@signal/shared';
import type { DetectContext } from './detectors';
import { processDelivery } from './process';

export interface SweepOptions {
  ctx: DetectContext;
  batch: number;
  maxBatches: number;
  maxAgeMs: number;
  logger?: Logger;
  /** Set → a flagged delivery also schedules a readiness refresh. */
  readinessDelayMs?: number;
}

export interface SweepResult {
  scanned: number;
  incidentsOpened: number;
  failed: number;
}

/** One group per documented provider + one for custom:* (default deadline). Deadline table = packages/shared/providers.ts. */
export function providerGroups(s: DeadlineSettings): { provider: string; like: boolean; deadlineMs: number }[] {
  return [
    ...Object.keys(PROVIDER_POLICIES).map((p) => ({ provider: p, like: false, deadlineMs: incompleteDeadlineMs(p, s) })),
    { provider: 'custom:%', like: true, deadlineMs: incompleteDeadlineMs('custom:x', s) },
  ];
}

/**
 * `incomplete` sweeper. Idempotent: a candidate disappears from the scan once its delivery is linked to an incomplete incident
 * (or finished); re-running changes nothing. Bounded: batch × maxBatches per call, age window (I14). One delivery failing
 * does not stop the sweep (counted, logged; next sweep retries it).
 */
export async function sweepIncomplete(pool: Pool, o: SweepOptions): Promise<SweepResult> {
  const res: SweepResult = { scanned: 0, incidentsOpened: 0, failed: 0 };
  const newerThan = new Date(o.ctx.now.getTime() - o.maxAgeMs);
  for (const g of providerGroups(o.ctx)) {
    const olderThan = new Date(o.ctx.now.getTime() - g.deadlineMs);
    let after: { at: Date; id: string } | undefined;
    for (let b = 0; b < o.maxBatches; b++) {
      const page: SweepCandidate[] = await findIncompleteCandidates(pool, {
        provider: g.provider, like: g.like, olderThan, newerThan, limit: o.batch, ...(after ? { after } : {}),
      });
      for (const c of page) {
        res.scanned++;
        try {
          const r = await processDelivery(pool, {
            projectId: c.projectId, environmentId: c.environmentId, deliveryId: c.deliveryId, ctx: o.ctx,
            ...(o.readinessDelayMs === undefined ? {} : { readinessDelayMs: o.readinessDelayMs }),
          });
          res.incidentsOpened += r.record?.opened ?? 0;
        } catch (err) {
          res.failed++;
          o.logger?.error({ err, deliveryId: c.deliveryId }, 'sweep: delivery failed');
        }
      }
      const last = page.at(-1);
      if (page.length < o.batch || !last) break;
      after = { at: last.firstReceivedAt, id: last.rowId };
    }
  }
  // Route requests that started and never finished (P3.2): counted here, judged by the `route` job it enqueues.
  try {
    await sweepRequests(pool, { now: o.ctx.now, limit: o.batch });
  } catch (err) {
    res.failed++;
    o.logger?.error({ err }, 'sweep: requests failed');
  }
  return res;
}
