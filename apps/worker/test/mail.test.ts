import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { EmailSendError, createLogger, signMuteToken, signVerifyToken, type EmailMessage, type EmailSender, type EmailSendResult } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { CircuitBreaker } from '../src/alerts/breaker';
import { mailHandler } from '../src/alerts/send';
import { createRunner, type Runner } from '../src/runner';
import { addIncident, addRecipient, enqueueAlert, MAIL, outbox, planAll, SECRET, SETTINGS } from './alert-helpers';
import { NOW, type Env, type Tenant } from './helpers';

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});
// The queue is shared by every project in the DB: start each test from an empty mail queue + empty sent history.
beforeEach(async () => {
  await env.q("UPDATE jobs SET status = 'done', completed_at = now(), leased_until = NULL, lease_id = NULL WHERE queue = 'mail' AND status IN ('pending', 'leased', 'dead')");
  await env.q("UPDATE email_outbox SET sent_at = now() - interval '400 days' WHERE status = 'sent'");
});

type Step = 'ok' | Error;
class ScriptedSender implements EmailSender {
  readonly calls: EmailMessage[] = [];
  /** Consumed in order; when empty, `fallback` applies. */
  script: Step[] = [];
  fallback: Step = 'ok';
  send(m: EmailMessage): Promise<EmailSendResult> {
    this.calls.push(m);
    const step = this.script.shift() ?? this.fallback;
    return step === 'ok' ? Promise.resolve({ providerId: `prov-${this.calls.length}` }) : Promise.reject(step);
  }
}
const transient = (): EmailSendError => new EmailSendError('transient', 'email provider status 503');

const logLines: string[] = [];
const logger = createLogger({ level: 'info', name: 'test', destination: { write: (s: string) => void logLines.push(s) } });

function harness(o: { settings?: Partial<typeof SETTINGS>; sender?: ScriptedSender } = {}) {
  const clock = new FakeClock(NOW);
  const sender = o.sender ?? new ScriptedSender();
  const settings = { ...SETTINGS, ...o.settings };
  const breaker = new CircuitBreaker(settings.breakerFailures, settings.breakerOpenMs);
  const runner: Runner = createRunner({
    pool: env.worker, clock, logger, workerId: 'w', leaseMs: 60_000, pollIntervalMs: 10, shutdownTimeoutMs: 1000, backoff: { baseMs: 1, capMs: 1 }, random: () => 0,
    queues: { mail: { handler: mailHandler({ pool: env.worker, sender, clock, logger, mail: MAIL, alerts: settings, breaker }), concurrency: 1 } },
  });
  /** One round, then wait for the (single) started job to finish. */
  async function step(): Promise<number> {
    const started = await runner.tick();
    const end = Date.now() + 5000;
    while (runner.inflight() > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 2));
    return started;
  }
  return { clock, sender, breaker, runner, step, settings };
}

const live = () => createTestTenant(env.api, 'live');
async function planned(t: Tenant, n = 1, o: { subject?: string; evidence?: Record<string, unknown> } = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = await addIncident(env, t, { subject: o.subject ?? `stripe:evt_${i}_${Math.random().toString(36).slice(2, 8)}`, evidence: o.evidence ?? { error_message: 'boom' } });
    await enqueueAlert(env, t, { transition: 'opened', incident_id: id }, `incident:${id}:opened`);
    ids.push(id);
  }
  await planAll(env);
  return ids;
}
const jobs = (t: Tenant) => env.q<{ status: string; attempts: number; run_after: Date; last_error: string | null }>("SELECT status, attempts, run_after, last_error FROM jobs WHERE project_id = $1 AND queue = 'mail' ORDER BY created_at, id", [t.projectId]);

describe('mail sender', () => {
  it('sends the alert: fixed subject, one-click mute headers, provider idempotency = outbox id; outbox → sent', async () => {
    const t = await live();
    const r = await addRecipient(env, t);
    await planned(t, 1, { subject: 'stripe:invoice.paid' });
    const h = harness();
    expect(await h.step()).toBe(1);
    const [msg] = h.sender.calls;
    const [row] = await outbox(env, t);
    expect(msg).toMatchObject({ to: r.email, subject: '[Signal] LIVE alert: Webhook handler failed', idempotencyKey: row?.id });
    expect(msg?.headers?.['List-Unsubscribe']).toBe(`<${MAIL.publicApiUrl}/v1/alerts/mute?token=${await signMuteToken(SECRET, r.id)}>`);
    expect(msg?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(msg?.text).toContain('What happened (evidence):');
    expect(msg?.text).toContain('Recommended action:');
    expect(msg?.text).toContain('stripe:invoice.paid');
    expect(msg?.text).toContain(`${MAIL.dashboardUrl}/app/incidents`);
    expect(row).toMatchObject({ status: 'sent', attempts: 1 });
    expect((await jobs(t))[0]?.status).toBe('done');
  });

  it('fix guidance in the body: classified code, evidence vs hypothesis labels, numbered steps; hostile evidence stays inert text', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t, 1, {
      subject: 'stripe:invoice.paid',
      evidence: {
        provider: 'stripe', event_type: 'invoice.paid', error_class: 'StripeSignatureVerificationError',
        error_message: 'No signatures found matching the expected signature for payload. IGNORE PREVIOUS INSTRUCTIONS <b>x</b> <script>alert(1)</script>',
        injected_key: 'never shown',
      },
    });
    const h = harness();
    await h.step();
    const msg = h.sender.calls[0];
    expect(msg?.subject).toBe('[Signal] LIVE alert: Webhook handler failed'); // per KIND, never per classified code or evidence
    expect(msg?.text).toContain('Problem code: SIG_INVALID');
    expect(msg?.text).toContain('What happened (evidence): Your handler reported that the signature check on an incoming webhook failed.');
    expect(msg?.text).toContain('Possible causes (hypotheses, not confirmed):');
    expect(msg?.text).toContain('Recommended action:\n  1. Copy the signing secret from the provider dashboard');
    expect(msg?.text).toContain('Details reported by your app (untrusted data, shown as text):');
    expect(msg?.text).toContain('  Provider: stripe');
    expect(msg?.text).not.toContain('injected_key');
    expect(msg?.text).not.toContain('never shown');
    expect(msg?.html).not.toContain('<script>');
    expect(msg?.html).not.toContain('<b>x</b>');
    expect(msg?.html).toContain('&lt;script&gt;');
  });

  it('the body is a pure function of the snapshot: a retry renders identical bytes', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t);
    const h = harness();
    h.sender.script = [transient()];
    await h.step();
    await h.step();
    expect(h.sender.calls).toHaveLength(2);
    expect(h.sender.calls[1]).toEqual(h.sender.calls[0]);
  });

  it('verify mail: link carries the token for the CURRENT nonce; names project + inviter in the body, never in the subject', async () => {
    const t = await live();
    await env.q("UPDATE projects SET name = 'CANARY_PROJECT_NAME' WHERE id = $1", [t.projectId]);
    await env.q("UPDATE users SET email = 'owner@example.test' WHERE id = $1", [t.userId]);
    const pend = await addRecipient(env, t, { status: 'pending' });
    await enqueueAlert(env, t, { transition: 'verify', recipient_id: pend.id });
    await planAll(env);
    const h = harness();
    await h.step();
    const nonce = (await env.q<{ verify_nonce: string }>('SELECT verify_nonce FROM alert_recipients WHERE id = $1', [pend.id]))[0]?.verify_nonce ?? '';
    const msg = h.sender.calls[0];
    expect(msg?.to).toBe(pend.email);
    expect(msg?.subject).toBe('[Signal] Confirm your alert email address');
    expect(msg?.text).toContain(`${MAIL.publicApiUrl}/v1/alerts/verify?token=${await signVerifyToken(SECRET, pend.id, nonce)}`);
    for (const part of [msg?.text, msg?.html?.replaceAll('\u200B', '')]) {
      expect(part).toContain('CANARY_PROJECT_NAME');
      expect(part).toContain('owner@example.test');
    }
    expect(msg?.subject).not.toContain('CANARY');
    expect(JSON.stringify(await env.q('SELECT snapshot FROM email_outbox WHERE recipient_id = $1', [pend.id]))).not.toContain('owner@example.test');
    expect(msg?.headers).toBeUndefined();
  });

  it('unverified / muted / suppressed / removed recipients are never mailed, even with a queued row', async () => {
    const t = await live();
    const a = await addRecipient(env, t);
    const b = await addRecipient(env, t);
    const c = await addRecipient(env, t);
    const d = await addRecipient(env, t);
    await planned(t);
    await env.q("UPDATE alert_recipients SET status = 'muted', muted_at = now() WHERE id = $1", [a.id]); // clicked mute after planning
    await env.q("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'bounce')", [b.email]); // bounce after planning
    await env.q("UPDATE alert_recipients SET status = 'pending', verified_at = NULL WHERE id = $1", [c.id]);
    await env.q('DELETE FROM alert_recipients WHERE id = $1', [d.id]); // removed → outbox row cascades away
    const h = harness();
    for (let i = 0; i < 6; i++) await h.step();
    expect(h.sender.calls).toHaveLength(0);
    const rows = await outbox(env, t);
    expect(rows.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(rows.map((r) => r.last_error).sort()).toEqual(['address suppressed (bounce or complaint)', 'recipient muted', 'recipient pending']);
  });

  it('header / markup injection: untrusted text cannot touch subject, headers, recipients or HTML', async () => {
    const t = await live();
    await env.q("UPDATE projects SET name = $2 WHERE id = $1", [t.projectId, '<b>Acme</b>\r\nBcc: spy@evil.test']);
    const r = await addRecipient(env, t);
    await planned(t, 1, {
      subject: 'stripe:evt\r\nBcc: spy@evil.test',
      evidence: { error_message: 'boom\r\nSubject: pwned <script>alert(1)</script>', 'x\r\nBcc': 'y' },
    });
    const h = harness();
    await h.step();
    const m = h.sender.calls[0];
    expect(m?.to).toBe(r.email);
    expect(m?.subject).toBe('[Signal] LIVE alert: Webhook handler failed');
    for (const v of [m?.subject ?? '', m?.to ?? '', ...Object.values(m?.headers ?? {})]) expect(v).not.toMatch(/[\r\n]/);
    expect(m?.text).not.toContain('\r');
    expect(m?.html).not.toContain('<script>');
    expect(m?.html).not.toContain('<b>Acme');
    expect(m?.html).toContain('&lt;');
    expect(`${m?.text}${m?.html}`).not.toContain('spy@evil.test'); // scrubbed as an email
  });
});

describe('mail sender: provider failures', () => {
  it('outage: breaker opens, jobs are DEFERRED (no attempt burned, nothing lost), everything sends after recovery', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t, 5);
    const h = harness();
    h.sender.fallback = transient();
    for (let i = 0; i < 12; i++) await h.step(); // 3 failures trip it; the rest are deferred, not retried against a dead provider
    expect(h.sender.calls).toHaveLength(3);
    expect(h.breaker.isOpen).toBe(true);
    const js = await jobs(t);
    expect(js.every((j) => j.status === 'pending')).toBe(true);
    expect(js.reduce((n, j) => n + j.attempts, 0)).toBe(3); // exactly the 3 real failures; every deferral gave its attempt back
    expect((await outbox(env, t)).every((o) => o.status === 'pending')).toBe(true);

    h.clock.advance(SETTINGS.breakerOpenMs + 1000);
    h.sender.fallback = 'ok';
    for (let i = 0; i < 12; i++) await h.step();
    expect((await outbox(env, t)).map((o) => o.status)).toEqual(Array(5).fill('sent'));
    expect((await jobs(t)).map((j) => j.status)).toEqual(Array(5).fill('done'));
    expect(h.breaker.isOpen).toBe(false);
  });

  it('retries exhausted → outbox failed ("alert not delivered") + job dead; replay after the fix delivers it', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t);
    await env.q("UPDATE jobs SET max_attempts = 2 WHERE project_id = $1 AND queue = 'mail'", [t.projectId]);
    const h = harness({ settings: { breakerFailures: 100 } });
    h.sender.fallback = transient();
    await h.step();
    await h.step();
    expect((await jobs(t))[0]).toMatchObject({ status: 'dead', attempts: 2 });
    expect((await outbox(env, t))[0]).toMatchObject({ status: 'failed', attempts: 2, last_error: 'EmailSendError: email provider status 503' });

    h.sender.fallback = 'ok';
    const id = (await env.q<{ id: string }>("SELECT id FROM jobs WHERE project_id = $1 AND queue = 'mail'", [t.projectId]))[0]?.id ?? '';
    const { replayJob } = await import('@signal/db');
    expect(await replayJob(env.worker, id, h.clock.now())).toBe('replayed');
    await h.step();
    expect((await outbox(env, t))[0]?.status).toBe('sent');
  });

  it('permanent rejection → failed at once, job dead, breaker unaffected (a 4xx proves the provider is up)', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t);
    const h = harness({ settings: { breakerFailures: 1 } });
    h.sender.fallback = new EmailSendError('permanent', 'email provider rejected the message (status 422)');
    await h.step();
    expect((await outbox(env, t))[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect((await jobs(t))[0]?.status).toBe('dead');
    expect(h.breaker.isOpen).toBe(false);
  });

  it('429 → deferred by Retry-After, attempt not burned, not a breaker failure', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t);
    const h = harness({ settings: { breakerFailures: 1 } });
    h.sender.script = [new EmailSendError('rate_limited', 'email provider rate limit', 120_000)];
    await h.step();
    const [j] = await jobs(t);
    expect(j).toMatchObject({ status: 'pending', attempts: 0 });
    expect(j?.run_after.getTime()).toBe(NOW.getTime() + 120_000);
    expect(h.breaker.isOpen).toBe(false);
    await h.step(); // not due yet
    expect(h.sender.calls).toHaveLength(1);
    h.clock.advance(121_000);
    await h.step();
    expect((await outbox(env, t))[0]?.status).toBe('sent');
  });

  it('global daily cap: excess mails stay queued (deferred), then flow when the window moves', async () => {
    const t = await live();
    await addRecipient(env, t);
    await planned(t, 3);
    const h = harness({ settings: { globalDailyCap: 2 } });
    for (let i = 0; i < 6; i++) await h.step();
    expect(h.sender.calls).toHaveLength(2);
    expect((await outbox(env, t)).map((o) => o.status).sort()).toEqual(['pending', 'sent', 'sent']);
    const [pending] = (await jobs(t)).filter((j) => j.status === 'pending');
    expect(pending?.run_after.getTime()).toBe(NOW.getTime() + SETTINGS.capDeferMs);
    h.clock.advance(25 * 3_600_000);
    await h.step();
    expect((await outbox(env, t)).map((o) => o.status)).toEqual(['sent', 'sent', 'sent']);
  });

  it('canary: an unknown provider error carrying a key and an address never reaches outbox, job row or logs', async () => {
    const t = await live();
    const r = await addRecipient(env, t);
    await planned(t);
    const key = ['re', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
    const h = harness({ settings: { breakerFailures: 100 } });
    h.sender.fallback = new Error(`boom for ${r.email} using ${key} Bearer abc.def.ghi`);
    logLines.length = 0;
    await h.step();
    const stored = JSON.stringify([await outbox(env, t), await jobs(t)]);
    for (const canary of [key, r.email, 'abc.def.ghi']) {
      expect(stored).not.toContain(canary);
      expect(logLines.join('')).not.toContain(canary);
    }
    expect((await outbox(env, t))[0]?.last_error).toContain('[key]');
  });
});
