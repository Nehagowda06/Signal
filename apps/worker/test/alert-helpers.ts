import { randomUUID } from 'node:crypto';
import { claimJobs, completeJob, type ClaimedJob } from '@signal/db';
import type { AlertSettings, IncidentKind, RecipientStatus } from '@signal/shared';
import { planAlertJob, type PlanResult } from '../src/alerts/plan';
import { NOW, type Env, type Tenant } from './helpers';

export const SECRET = 'test-alert-secret-0123456789-abcdefghij';
export const SETTINGS: AlertSettings = {
  cooldownMs: 3_600_000, projectDailyCap: 50, globalDailyCap: 100, capDeferMs: 900_000, breakerFailures: 3, breakerOpenMs: 60_000,
};
export const MAIL = {
  provider: { kind: 'smtp', host: 'smtp.example.test', port: 587, user: 'u', pass: 'unused-pass', tls: 'starttls' }, fromAddress: 'alerts@example.test', tokenSecret: SECRET,
  publicApiUrl: 'https://api.example.test', dashboardUrl: 'https://app.example.test', timeoutMs: 1000,
} as const;

let seq = 0;
export const email = (tag = 'u'): string => `${tag}${++seq}-${randomUUID().slice(0, 6)}@example.com`;

export async function addRecipient(env: Env, t: Tenant, o: { email?: string; status?: RecipientStatus; expiresInMs?: number } = {}): Promise<{ id: string; email: string }> {
  const e = o.email ?? email();
  const status = o.status ?? 'verified';
  const r = await env.q<{ id: string }>(
    `INSERT INTO alert_recipients (project_id, email, status, verify_nonce, verify_expires_at, verify_window_start, created_by, verified_at, muted_at)
     VALUES ($1, $2, $3::text, md5(random()::text) || md5(random()::text), $4::timestamptz, $5::timestamptz, $6, CASE WHEN $3::text = 'pending' THEN NULL ELSE $5::timestamptz END, CASE WHEN $3::text = 'muted' THEN $5::timestamptz ELSE NULL END) RETURNING id`,
    [t.projectId, e, status, new Date(NOW.getTime() + (o.expiresInMs ?? 3_600_000)).toISOString(), NOW.toISOString(), t.userId],
  );
  return { id: r[0]?.id ?? '', email: e };
}

export async function addIncident(
  env: Env, t: Tenant,
  o: { kind?: IncidentKind; subject?: string; status?: 'open' | 'resolved'; evidence?: Record<string, unknown> | null } = {},
): Promise<string> {
  const status = o.status ?? 'open';
  const r = await env.q<{ id: string }>(
    `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, status, occurrence_count, first_seen_at, last_seen_at, last_evidence, resolved_at, resolved_by)
     VALUES ($1, $2, $3, $4, 'high', 'evidence', 'high', $5::text, 1, $6::timestamptz, $6::timestamptz, $7::jsonb, CASE WHEN $5::text = 'resolved' THEN $6::timestamptz END, CASE WHEN $5::text = 'resolved' THEN 'auto' END) RETURNING id`,
    [t.projectId, t.environmentId, o.kind ?? 'failed', o.subject ?? `stripe:evt_${randomUUID().slice(0, 8)}`, status, NOW.toISOString(), o.evidence === undefined ? '{}' : JSON.stringify(o.evidence)],
  );
  return r[0]?.id ?? '';
}

export async function enqueueAlert(env: Env, t: Tenant, payload: Record<string, string>, dedupe: string = randomUUID()): Promise<void> {
  await env.q("INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at) VALUES ($1, 'alert', $2::jsonb, $3, $4, $4)", [t.projectId, JSON.stringify(payload), dedupe, NOW.toISOString()]);
}

/** Claim + plan every runnable `alert` job (what the runner does, minus the loop). */
export async function planAll(env: Env, now: Date = NOW, settings: AlertSettings = SETTINGS): Promise<PlanResult[]> {
  const out: PlanResult[] = [];
  for (;;) {
    const jobs = await claimJobs(env.worker, { queue: 'alert', limit: 50, leaseMs: 60_000, workerId: 't', now });
    if (jobs.length === 0) return out;
    const results = await Promise.all(jobs.map(async (j: ClaimedJob) => {
      const r = await planAlertJob(env.worker, j, { now, settings });
      await completeJob(env.worker, j, now);
      return r;
    }));
    out.push(...results);
  }
}

export const outbox = (env: Env, t: Tenant) =>
  env.q<{ id: string; kind: string; status: string; recipient_id: string; incident_id: string | null; attempts: number; last_error: string | null; dedupe_key: string }>(
    'SELECT id, kind, status, recipient_id, incident_id, attempts, last_error, dedupe_key FROM email_outbox WHERE project_id = $1 ORDER BY created_at, id', [t.projectId]);
export const decisions = (env: Env, t: Tenant) =>
  env.q<{ incident_id: string; transition: string; decision: string; recipients: number }>('SELECT incident_id, transition, decision, recipients FROM incident_alerts WHERE project_id = $1 ORDER BY decided_at, incident_id, transition', [t.projectId]);
