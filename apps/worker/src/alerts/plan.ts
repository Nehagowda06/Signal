import {
  getAlertDecision, getRuleOverride, claimCooldown, countProjectAlertMail, listMailableRecipientIds, loadAlertIncident,
  loadEnvironmentKind, loadRecipientForVerify, lockProjectAlerts, payloadId, queueMail, recordAlertDecision, withWorkerTx,
  type AlertIncident, type ClaimedJob, type Pool, type WorkerTx,
} from '@signal/db';
import {
  ALERT_JOB_KINDS, defaultAlertEnabled, isAlertableKind, PermanentError, scrubText, subjectText,
  type AlertDecision, type AlertJobKind, type AlertSettings, type AlertTransition,
} from '@signal/shared';
import type { AlertSnapshot } from './template';

// `alert` queue consumer = PLANNER. Turns an incident transition (or a verify / test request) into outbox rows.
// Safe for retry / duplicate / crash: everything happens in ONE project-scoped tx (nothing partial commits), the
// per-(incident,transition) decision row is the exactly-once marker, outbox dedupe_key the backstop.
// Order inside a decision (opened): rule → recipients → project daily cap → cooldown (consumes the window LAST, so a
// suppressed alert never burns the cooldown). Recovery follows the OPEN decision, not the rules: you are told it
// recovered iff you were told it broke.

const DAY_MS = 86_400_000;

export interface PlanContext {
  now: Date;
  settings: AlertSettings;
}

export type PlanResult =
  | { type: 'incident'; transition: AlertTransition; decision: AlertDecision; recipients: number; replay: boolean }
  | { type: 'gone' }
  | { type: 'verify'; queued: boolean }
  | { type: 'test'; queued: number; capped: boolean };

function parsePayload(payload: unknown): { transition: AlertJobKind } {
  const t = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>).transition : undefined;
  if (typeof t !== 'string' || !(ALERT_JOB_KINDS as readonly string[]).includes(t)) throw new PermanentError('invalid_request', { message: 'job payload: bad transition' });
  return { transition: t as AlertJobKind };
}

/** Small, scrubbed, frozen copy of what the mail will say (I3 again at the boundary; evidence is display-only). */
export function snapshotOf(i: AlertIncident): AlertSnapshot {
  const evidence: AlertSnapshot['evidence'] = {};
  for (const [k, v] of Object.entries(i.lastEvidence ?? {}).slice(0, 12)) {
    evidence[scrubText(k, 60)] = typeof v === 'string' ? scrubText(v, 200) : typeof v === 'number' || typeof v === 'boolean' ? v : null;
  }
  return {
    v: 1, project: scrubText(i.projectName, 80), env: i.envKind, kind: i.kind, subject: subjectText(i.kind, i.subjectKey), severity: i.severity,
    basis: i.basis, confidence: i.confidence, count: i.occurrenceCount, firstSeen: i.firstSeenAt.toISOString(), lastSeen: i.lastSeenAt.toISOString(),
    resolvedBy: i.resolvedBy, evidence,
  };
}

async function capReached(tx: WorkerTx, ctx: PlanContext, adding: number): Promise<boolean> {
  const used = await countProjectAlertMail(tx, new Date(ctx.now.getTime() - DAY_MS));
  return used + adding > ctx.settings.projectDailyCap;
}

async function decideOpened(tx: WorkerTx, inc: AlertIncident, ctx: PlanContext): Promise<{ decision: AlertDecision; recipients: string[] }> {
  if (!isAlertableKind(inc.kind)) return { decision: 'not_alertable', recipients: [] };
  const override = await getRuleOverride(tx, inc.environmentId, inc.kind);
  if (!(override ?? defaultAlertEnabled(inc.envKind, inc.kind))) return { decision: 'rule_off', recipients: [] };
  const recipients = await listMailableRecipientIds(tx);
  if (recipients.length === 0) return { decision: 'no_recipients', recipients };
  if (await capReached(tx, ctx, recipients.length)) return { decision: 'capped', recipients: [] };
  const won = await claimCooldown(tx, { environmentId: inc.environmentId, kind: inc.kind, subjectKey: inc.subjectKey, cooldownMs: ctx.settings.cooldownMs, now: ctx.now });
  return won ? { decision: 'planned', recipients } : { decision: 'cooldown', recipients: [] };
}

async function decideResolved(tx: WorkerTx, inc: AlertIncident, ctx: PlanContext): Promise<{ decision: AlertDecision; recipients: string[] }> {
  // Open decision may not exist yet (jobs run in any order): decide it first, in this same tx.
  let opened = await getAlertDecision(tx, inc.id, 'opened');
  if (opened === null) {
    const d = await decideOpened(tx, inc, ctx);
    await persistDecision(tx, inc, 'opened', d, ctx);
    opened = d.decision;
  }
  if (opened !== 'planned') return { decision: 'no_open_alert', recipients: [] };
  const recipients = await listMailableRecipientIds(tx);
  if (recipients.length === 0) return { decision: 'no_recipients', recipients };
  if (await capReached(tx, ctx, recipients.length)) return { decision: 'capped', recipients: [] };
  return { decision: 'planned', recipients };
}

async function persistDecision(
  tx: WorkerTx, inc: AlertIncident, transition: AlertTransition, d: { decision: AlertDecision; recipients: string[] }, ctx: PlanContext,
): Promise<boolean> {
  const first = await recordAlertDecision(tx, {
    incidentId: inc.id, environmentId: inc.environmentId, transition, decision: d.decision, recipients: d.recipients.length, now: ctx.now,
  });
  if (!first) return false;
  if (d.decision === 'planned') {
    const snap = snapshotOf(inc);
    for (const rid of d.recipients) {
      await queueMail(tx, { recipientId: rid, incidentId: inc.id, kind: transition, dedupeKey: `inc:${inc.id}:${transition}:${rid}`, snapshot: snap as unknown as Record<string, unknown>, now: ctx.now });
    }
  }
  return true;
}

async function planIncident(tx: WorkerTx, incidentId: string, transition: AlertTransition, ctx: PlanContext): Promise<PlanResult> {
  await lockProjectAlerts(tx);
  const existing = await getAlertDecision(tx, incidentId, transition);
  if (existing !== null) return { type: 'incident', transition, decision: existing, recipients: 0, replay: true };
  const inc = await loadAlertIncident(tx, incidentId);
  if (!inc) return { type: 'gone' };
  const d = transition === 'opened' ? await decideOpened(tx, inc, ctx) : await decideResolved(tx, inc, ctx);
  await persistDecision(tx, inc, transition, d, ctx);
  return { type: 'incident', transition, decision: d.decision, recipients: d.recipients.length, replay: false };
}

async function planTest(tx: WorkerTx, environmentId: string, jobId: string, ctx: PlanContext): Promise<PlanResult> {
  await lockProjectAlerts(tx);
  const env = await loadEnvironmentKind(tx, environmentId);
  if (!env) return { type: 'gone' };
  const recipients = await listMailableRecipientIds(tx);
  if (recipients.length === 0) return { type: 'test', queued: 0, capped: false };
  if (await capReached(tx, ctx, recipients.length)) return { type: 'test', queued: 0, capped: true };
  const snap: AlertSnapshot = {
    v: 1, project: scrubText(env.projectName, 80), env: env.kind, kind: null, subject: 'test', severity: null, basis: null, confidence: null,
    count: 0, firstSeen: null, lastSeen: null, resolvedBy: null, evidence: {},
  };
  let queued = 0;
  for (const rid of recipients) {
    if (await queueMail(tx, { recipientId: rid, incidentId: null, kind: 'test', dedupeKey: `test:${jobId}:${rid}`, snapshot: snap as unknown as Record<string, unknown>, now: ctx.now })) queued++;
  }
  return { type: 'test', queued, capped: false };
}

async function sha256Hex16(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verification mail goes ONLY to the pending address itself (the one allowed mail before confirmation). */
async function planVerify(tx: WorkerTx, recipientId: string, ctx: PlanContext): Promise<PlanResult> {
  const r = await loadRecipientForVerify(tx, recipientId);
  if (!r || r.status !== 'pending' || r.suppressed || r.expiresAt.getTime() <= ctx.now.getTime()) return { type: 'verify', queued: false };
  const snap: AlertSnapshot = {
    v: 1, project: scrubText(r.projectName, 80), env: 'live', kind: null, subject: 'verify', severity: null, basis: null, confidence: null,
    count: 0, firstSeen: null, lastSeen: null, resolvedBy: null, evidence: {},
  };
  const queued = await queueMail(tx, {
    recipientId, incidentId: null, kind: 'verify', dedupeKey: `verify:${recipientId}:${await sha256Hex16(r.nonce)}`, snapshot: snap as unknown as Record<string, unknown>, now: ctx.now,
  });
  return { type: 'verify', queued };
}

/** Handler body for one `alert` job (payload = ids only; validated: job payload is untrusted input). */
export async function planAlertJob(pool: Pool, job: ClaimedJob, ctx: PlanContext): Promise<PlanResult> {
  const { transition } = parsePayload(job.payload);
  return withWorkerTx(pool, job.projectId, (tx) => {
    switch (transition) {
      case 'opened':
      case 'resolved':
        return planIncident(tx, payloadId(job.payload, 'incident_id'), transition, ctx);
      case 'test':
        return planTest(tx, payloadId(job.payload, 'environment_id'), job.id, ctx);
      case 'verify':
        return planVerify(tx, payloadId(job.payload, 'recipient_id'), ctx);
    }
  });
}
