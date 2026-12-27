import {
  countSentSince, loadInviterEmail, loadOutboxForSend, markOutboxCancelled, markOutboxFailed, markOutboxSent, payloadId, recordOutboxAttempt, withWorkerTx,
  type ClaimedJob, type OutboxForSend, type Pool,
} from '@signal/db';
import { EmailSendError, PermanentError, scrubText, SUPPRESSED_REASON, TransientError, type AlertSettings, type Clock, type EmailSender, type Logger, type MailSettings } from '@signal/shared';
import { DeferJob, type JobHandler } from '../runner';
import type { CircuitBreaker } from './breaker';
import { renderMail, type AlertSnapshot } from './template';

// `mail` queue consumer = SENDER. At-least-once: the outbox row (dedupe_key unique) is the identity; the provider
// idempotency key = outbox id (same body on retry, see template.ts) collapses a crash between "sent" and "marked sent".
// No HTTP inside a DB tx: load tx → send → mark tx.

const DAY_MS = 86_400_000;
const MIN_DEFER_MS = 1000;
const DEFAULT_RATE_DEFER_MS = 60_000;

export interface MailDeps {
  pool: Pool;
  sender: EmailSender;
  clock: Clock;
  logger: Logger;
  mail: MailSettings;
  alerts: AlertSettings;
  breaker: CircuitBreaker;
}

/** Why this mail must NOT be sent (null = eligible). Unverified/muted/suppressed/removed recipients are never mailed. */
export function ineligibleReason(o: OutboxForSend, now: Date): string | null {
  const r = o.recipient;
  if (!r) return 'recipient removed';
  if (r.suppressed) return SUPPRESSED_REASON;
  if (o.kind === 'verify') {
    if (r.status !== 'pending') return 'recipient no longer pending';
    if (r.expiresAt.getTime() <= now.getTime()) return 'verification expired';
    return null;
  }
  if (r.status !== 'verified') return `recipient ${r.status}`;
  return null;
}

export function mailHandler(d: MailDeps): JobHandler {
  return async (job: ClaimedJob): Promise<void> => {
    const outboxId = payloadId(job.payload, 'outbox_id');
    const now = d.clock.now();
    const o = await withWorkerTx(d.pool, job.projectId, (tx) => loadOutboxForSend(tx, outboxId));
    if (!o || o.status === 'sent' || o.status === 'cancelled') return; // duplicate/replayed job: nothing to do

    const reason = ineligibleReason(o, now);
    if (reason !== null) {
      await withWorkerTx(d.pool, job.projectId, (tx) => markOutboxCancelled(tx, o.id, reason, now));
      return;
    }
    const recipient = o.recipient;
    if (!recipient) return; // unreachable (ineligibleReason covers it); narrows the type

    // Global daily cap: queued, not lost — wait for the window to free.
    if ((await countSentSince(d.pool, new Date(now.getTime() - DAY_MS))) >= d.alerts.globalDailyCap) {
      throw new DeferJob(new Date(now.getTime() + d.alerts.capDeferMs), 'global daily send cap reached');
    }
    const gate = d.breaker.tryAcquire(now.getTime());
    if (!gate.allowed) throw new DeferJob(new Date(gate.until), 'email provider circuit open');

    const st: { outcome: 'success' | 'failure' | 'neutral' } = { outcome: 'neutral' };
    try {
      const inviter = o.kind === 'verify' ? await withWorkerTx(d.pool, job.projectId, (tx) => loadInviterEmail(tx, recipient.id)) : null;
      const body = await renderMail(o.kind, o.snapshot as unknown as AlertSnapshot, {
        publicApiUrl: d.mail.publicApiUrl, dashboardUrl: d.mail.dashboardUrl, tokenSecret: d.mail.tokenSecret,
        recipient: { id: recipient.id, nonce: recipient.nonce }, projectId: job.projectId, inviter,
      });
      let providerId: string | null;
      try {
        ({ providerId } = await d.sender.send({ ...body, to: recipient.email, idempotencyKey: o.id }));
        st.outcome = 'success';
      } catch (err) {
        if (err instanceof EmailSendError && err.failure === 'rate_limited') {
          // Provider is alive, just busy: honor Retry-After, no attempt burned, not a breaker failure.
          throw new DeferJob(new Date(now.getTime() + Math.max(MIN_DEFER_MS, err.retryAfterMs ?? DEFAULT_RATE_DEFER_MS)), 'email provider rate limited');
        }
        st.outcome = err instanceof EmailSendError && err.failure === 'permanent' ? 'success' : 'failure'; // a 4xx reply proves the provider is up
        throw err;
      }
      const sentAt = d.clock.now();
      await withWorkerTx(d.pool, job.projectId, async (tx) => {
        await recordOutboxAttempt(tx, o.id, null, sentAt);
        await markOutboxSent(tx, o.id, providerId, sentAt);
      });
    } catch (err) {
      if (err instanceof DeferJob) throw err;
      const summary = err instanceof Error ? scrubText(`${err.name}: ${err.message}`, 500) : 'unknown error';
      const failedAt = d.clock.now();
      const permanent = err instanceof EmailSendError && err.failure === 'permanent';
      const lastAttempt = job.attempts >= job.maxAttempts;
      await withWorkerTx(d.pool, job.projectId, async (tx) => {
        await recordOutboxAttempt(tx, o.id, summary, failedAt);
        // Terminal → dashboard shows "alert not delivered". The dead job stays replayable (failed → sent is allowed).
        if (permanent || lastAttempt) await markOutboxFailed(tx, o.id, summary, failedAt);
      });
      if (permanent) throw new PermanentError('invalid_request', { message: summary });
      // Logs and job.last_error only ever see the scrubbed summary (an unknown error may carry addresses or keys).
      throw err instanceof EmailSendError ? err : new TransientError('internal_error', { message: summary });
    } finally {
      if (st.outcome === 'success') d.breaker.success();
      else if (st.outcome === 'failure') d.breaker.failure(d.clock.now().getTime());
      else d.breaker.release();
    }
  };
}
