import {
  autoEnableStepRule, autoResolve, enqueueReadiness, eventSatisfiesRule, loadDeliveryFacts, loadStepRule, lockDelivery, lockEvent, peekEventKey,
  recordFindings, resolveSatisfiedStepIncidents, withWorkerTx,
  type AppliedStepRule, type Pool, type RecordResult, type WorkerTx,
} from '@signal/db';
import { AUTO_RESOLVE_KINDS, starterStepsFor, type DeliveryFacts } from '@signal/shared';
import { detectAll, subjectOf, type DetectContext } from './detectors';

export interface ProcessResult {
  status: 'processed' | 'gone' | 'synthetic';
  record?: RecordResult;
  /** Auto-resolvable findings not opened because their event had already recovered (no open→instant-recover noise). */
  skippedRecovered?: number;
  resolved: string[];
}

/**
 * P2.4: the expected-step rule for a processed delivery of a trusted event. No rule row + a starter step name in the reported
 * steps → add the enabled `auto` rule (idempotent). A missing or disabled rule = off: an unannotated handler never alarms.
 */
async function withStepRule(tx: WorkerTx, environmentId: string, f: DeliveryFacts): Promise<{ facts: DeliveryFacts; rule: AppliedStepRule | null }> {
  if (f.eventId === null || f.eventType === null || f.outcome !== 'processed') return { facts: f, rule: null };
  let rule = await loadStepRule(tx, environmentId, f.provider, f.eventType);
  if (rule === null) {
    const starter = starterStepsFor(f.provider, f.eventType);
    if (starter.length > 0 && (f.steps ?? []).some((s) => starter.includes(s.name))) {
      rule = await autoEnableStepRule(tx, { environmentId, provider: f.provider, eventType: f.eventType, steps: starter });
    }
  }
  if (rule === null || !rule.enabled) return { facts: f, rule: null };
  const ruleEventSatisfied = await eventSatisfiesRule(tx, { environmentId, provider: f.provider, eventId: f.eventId, rule });
  return { facts: { ...f, stepRule: { id: rule.id, steps: rule.steps, anyOf: rule.anyOf }, ruleEventSatisfied }, rule };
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
    const loaded = await loadDeliveryFacts(tx, o.environmentId, o.deliveryId);
    if (!loaded) return { status: 'gone', resolved: [] };
    if (loaded.synthetic) return { status: 'synthetic', resolved: [] };
    const { facts, rule } = await withStepRule(tx, o.environmentId, loaded);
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
    // The event now satisfies its rule: recover the step-rule incidents (payment / email status) it was linked to (only when ALL their events did).
    if (rule !== null && facts.ruleEventSatisfied === true && facts.eventId !== null) {
      resolved.push(...await resolveSatisfiedStepIncidents(tx, {
        environmentId: o.environmentId, provider: facts.provider, eventId: facts.eventId, subjectKey: subjectOf(facts.provider, facts.eventType), rule, now: o.ctx.now,
      }));
    }
    if (o.readinessDelayMs !== undefined) {
      await enqueueReadiness(tx, { projectId: o.projectId, environmentId: o.environmentId, now: o.ctx.now, delayMs: o.readinessDelayMs });
    }
    return { status: 'processed', record, resolved, skippedRecovered: all.length - findings.length };
  });
}
