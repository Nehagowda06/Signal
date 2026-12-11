import {
  autoResolve, enqueueReadiness, loadDeliveryFacts, lockDelivery, lockEvent, peekEventKey, recordFindings, withWorkerTx,
  type Pool, type RecordResult,
} from '@signal/db';
import { AUTO_RESOLVE_KINDS } from '@signal/shared';
import { detectAll, type DetectContext } from './detectors';

export interface ProcessResult {
  status: 'processed' | 'gone' | 'synthetic';
  record?: RecordResult;
  /** Auto-resolvable findings not opened because their event had already recovered (no open→instant-recover noise). */
  skippedRecovered?: number;
  resolved: string[];
}

/**
 * Detect for ONE delivery, in ONE project-scoped tx (single code path for the detect job and the sweeper).
 * Safe for retry / duplicate / crash: nothing commits unless everything does (rerun = same result), findings are
 * linked once per (env, kind, linkKey), alert jobs ride the same tx. Locks: delivery → event (see packages/db/detect.ts).
 */
export async function processDelivery(
  pool: Pool,
  o: { projectId: string; environmentId: string; deliveryId: string; ctx: DetectContext; readinessDelayMs?: number },
): Promise<ProcessResult> {
  return withWorkerTx(pool, o.projectId, async (tx) => {
    await lockDelivery(tx, o.environmentId, o.deliveryId);
    const key = await peekEventKey(tx, o.environmentId, o.deliveryId);
    if (key) await lockEvent(tx, o.environmentId, key.provider, key.eventId);
    const facts = await loadDeliveryFacts(tx, o.environmentId, o.deliveryId);
    if (!facts) return { status: 'gone', resolved: [] };
    if (facts.synthetic) return { status: 'synthetic', resolved: [] };
    const all = detectAll(facts, o.ctx);
    // failed/incomplete for an event that ALREADY has a processed valid delivery: recovered before we looked
    // (retry won, or backlog) → not actionable. Kept out so the outcome does not depend on job timing.
    const recovered = (facts.eventProcessedDeliveries ?? 0) >= 1;
    const findings = all.filter((f) => !(recovered && f.eventId !== null && AUTO_RESOLVE_KINDS.includes(f.kind)));
    const record = await recordFindings(tx, o.environmentId, findings, o.ctx.now);
    const resolved = await autoResolve(
      tx, o.environmentId,
      { provider: facts.provider, eventId: facts.eventId, deliveryId: facts.deliveryId, extraIncidentIds: record.incidentIds },
      o.ctx.now,
    );
    if (o.readinessDelayMs !== undefined) {
      await enqueueReadiness(tx, { projectId: o.projectId, environmentId: o.environmentId, now: o.ctx.now, delayMs: o.readinessDelayMs });
    }
    return { status: 'processed', record, resolved, skippedRecovered: all.length - findings.length };
  });
}
