import { PermanentError, stepRuleIncidentKind, type EnvKind, type StepRuleSource } from '@signal/shared';
import { enqueueAlert } from './detect';
import { clientOf, type UserTx, type WorkerTx } from './tx';
import { appendAudit } from './users';

// Expected-step rules (P2.4). Dashboard side (UserTx, RLS owner) + detect-job side (WorkerTx, project ctx). SQL lives here only.
// ONE definition of "a delivery satisfies a rule" (STEPS_SATISFY, SQL): every step in `req` reported ok, and, when `any` is
// not empty, at least one step of `any` reported ok. The family match is mirrored by stepRuleMatches (shared); a parity test pins both.

/** `d` = deliveries alias; `req`/`any` = text[] parameters. Steps are jsonb [{name, ok, ...}]; null steps = none reported. */
const STEPS_SATISFY = (d: string, req: string, any: string): string => `(
  NOT EXISTS (SELECT 1 FROM unnest(${req}::text[]) r(n) WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(${d}.steps, '[]'::jsonb)) s WHERE s->>'name' = r.n AND s->>'ok' = 'true'))
  AND (cardinality(${any}::text[]) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(${d}.steps, '[]'::jsonb)) s WHERE s->>'name' = ANY(${any}::text[]) AND s->>'ok' = 'true')))`;

export interface StepRuleRecord {
  id: string;
  env: EnvKind;
  provider: string;
  /** Exact event type, or a family `prefix.*`. */
  eventType: string;
  steps: string[];
  anyOf: string[];
  enabled: boolean;
  source: StepRuleSource;
  createdAt: Date;
  updatedAt: Date;
}

interface Row {
  id: string; env: EnvKind; provider: string; event_type: string; steps: string[]; any_of: string[]; enabled: boolean; source: StepRuleSource;
  created_at: Date; updated_at: Date;
}
const COLS = 'r.id, e.kind AS env, r.provider, r.event_type, r.steps, r.any_of, r.enabled, r.source, r.created_at, r.updated_at';
const FROM = 'FROM expected_step_rules r JOIN environments e ON e.id = r.environment_id AND e.project_id = r.project_id';
const toRecord = (r: Row): StepRuleRecord => ({
  id: r.id, env: r.env, provider: r.provider, eventType: r.event_type, steps: r.steps, anyOf: r.any_of, enabled: r.enabled, source: r.source,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

// ---- dashboard side ---------------------------------------------------------------------------------------

/** Caller passed assertProjectAccess. Bounded by the per-environment quota (+ the few starter rows). */
export async function listStepRules(tx: UserTx, projectId: string, env: EnvKind): Promise<StepRuleRecord[]> {
  const r = await clientOf(tx).query<Row>(
    `SELECT ${COLS} ${FROM} WHERE r.project_id = $1 AND e.kind = $2 ORDER BY r.provider, r.event_type LIMIT 200`, [projectId, env],
  );
  return r.rows.map(toRecord);
}

export interface PutStepRuleInput {
  projectId: string;
  env: EnvKind;
  provider: string;
  eventType: string;
  steps: readonly string[];
  anyOf: readonly string[];
  enabled: boolean;
  maxRules: number;
  now: Date;
  requestId?: string | undefined;
}

/**
 * Create or replace the rule of (environment, provider, event type); the row becomes `user`-owned (the worker never edits it).
 * Atomic upsert; the quota is checked under a per-project advisory lock so concurrent puts cannot exceed it. A replace never
 * counts against the quota. Safe to repeat: same input → same row.
 */
export async function putStepRule(tx: UserTx, i: PutStepRuleInput): Promise<StepRuleRecord> {
  const c = clientOf(tx);
  const e = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env]);
  const envId = e.rows[0]?.id;
  if (envId === undefined) throw new PermanentError('not_found');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 8))', [`step_rules:${i.projectId}`]);
  const has = await c.query('SELECT 1 FROM expected_step_rules WHERE environment_id = $1 AND provider = $2 AND event_type = $3', [envId, i.provider, i.eventType]);
  if (has.rowCount === 0) {
    const n = await c.query<{ n: string }>('SELECT count(*) AS n FROM expected_step_rules WHERE environment_id = $1', [envId]);
    if (Number(n.rows[0]?.n) >= i.maxRules) throw new PermanentError('limit_reached');
  }
  const r = await c.query<{ id: string }>(
    `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, any_of, enabled, source)
     VALUES ($1, $2, $3, $4, $5::text[], $6::text[], $7, 'user')
     ON CONFLICT (environment_id, provider, event_type)
     DO UPDATE SET steps = EXCLUDED.steps, any_of = EXCLUDED.any_of, enabled = EXCLUDED.enabled, source = 'user', updated_at = $8
     RETURNING id`,
    [i.projectId, envId, i.provider, i.eventType, [...i.steps], [...i.anyOf], i.enabled, i.now.toISOString()],
  );
  const id = r.rows[0]?.id;
  if (id === undefined) throw new Error('step rule upsert returned no row');
  await appendAudit(tx, { action: 'step_rule.put', requestId: i.requestId, projectId: i.projectId, targetId: id });
  const out = await c.query<Row>(`SELECT ${COLS} ${FROM} WHERE r.id = $1 AND r.project_id = $2`, [id, i.projectId]);
  const row = out.rows[0];
  if (!row) throw new PermanentError('not_found');
  return toRecord(row);
}

/**
 * Removes the row: the default behaviour returns (a starter step name seen again adds an `auto` rule). To keep a rule OFF, put it
 * with enabled=false instead. Not owned / unknown → not_found (404).
 */
export async function deleteStepRule(tx: UserTx, i: { projectId: string; id: string; requestId?: string | undefined }): Promise<void> {
  const r = await clientOf(tx).query('DELETE FROM expected_step_rules WHERE id = $1 AND project_id = $2', [i.id, i.projectId]);
  if (r.rowCount !== 1) throw new PermanentError('not_found');
  await appendAudit(tx, { action: 'step_rule.delete', requestId: i.requestId, projectId: i.projectId, targetId: i.id });
}

// ---- detect-job side (project ctx) ----------------------------------------------------------------------------

export interface AppliedStepRule {
  id: string;
  steps: string[];
  anyOf: string[];
  enabled: boolean;
  source: StepRuleSource;
}

/** The rule that applies to (provider, event type): the exact row first, else the longest matching family. null = none. */
export async function loadStepRule(tx: WorkerTx, environmentId: string, provider: string, eventType: string): Promise<AppliedStepRule | null> {
  const r = await clientOf(tx).query<{ id: string; steps: string[]; any_of: string[]; enabled: boolean; source: StepRuleSource }>(
    `SELECT id, steps, any_of, enabled, source FROM expected_step_rules
     WHERE environment_id = $1 AND project_id = $2 AND provider = $3
       AND (event_type = $4 OR (right(event_type, 2) = '.*' AND starts_with($4, left(event_type, -1))))
     ORDER BY (event_type = $4) DESC, length(event_type) DESC LIMIT 1`,
    [environmentId, tx.projectId, provider, eventType],
  );
  const row = r.rows[0];
  return row ? { id: row.id, steps: row.steps, anyOf: row.any_of, enabled: row.enabled, source: row.source } : null;
}

/**
 * Add the enabled starter rule of an event type. Idempotent and race-safe: the UNIQUE key decides, DO NOTHING on a conflict
 * (a user rule, or another job, won). Returns whatever rule now applies.
 */
export async function autoEnableStepRule(
  tx: WorkerTx, o: { environmentId: string; provider: string; eventType: string; steps: readonly string[] },
): Promise<AppliedStepRule | null> {
  await clientOf(tx).query(
    `INSERT INTO expected_step_rules (project_id, environment_id, provider, event_type, steps, any_of, enabled, source)
     VALUES ($1, $2, $3, $4, $5::text[], '{}', true, 'auto') ON CONFLICT (environment_id, provider, event_type) DO NOTHING`,
    [tx.projectId, o.environmentId, o.provider, o.eventType, [...o.steps]],
  );
  return loadStepRule(tx, o.environmentId, o.provider, o.eventType);
}

/** Some processed, valid, non-synthetic delivery of this event (any arrival order) satisfies the rule. */
export async function eventSatisfiesRule(
  tx: WorkerTx, o: { environmentId: string; provider: string; eventId: string; rule: { steps: readonly string[]; anyOf: readonly string[] } },
): Promise<boolean> {
  const r = await clientOf(tx).query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM deliveries d WHERE d.environment_id = $1 AND d.project_id = $2 AND d.provider = $3 AND d.event_id = $4
       AND d.signature = 'valid' AND d.outcome = 'processed' AND NOT d.synthetic AND ${STEPS_SATISFY('d', '$5', '$6')}) AS ok`,
    [o.environmentId, tx.projectId, o.provider, o.eventId, [...o.rule.steps], [...o.rule.anyOf]],
  );
  return r.rows[0]?.ok === true;
}

/**
 * Auto-resolve the step-rule incidents (`payment_not_applied` / `email_status_not_applied`, by provider) of this subject that this event is linked to, when EVERY linked event now has a
 * processed delivery that satisfies the rule (a partial recovery keeps it open). One conditional UPDATE: only the winner of a race
 * (auto vs manual) enqueues the recovery alert. Safe to repeat.
 */
export async function resolveSatisfiedStepIncidents(
  tx: WorkerTx,
  o: { environmentId: string; provider: string; eventId: string; subjectKey: string; rule: { steps: readonly string[]; anyOf: readonly string[] }; now: Date },
): Promise<string[]> {
  const c = clientOf(tx);
  const r = await c.query<{ id: string }>(
    `WITH cand AS (
       SELECT i.id FROM incidents i
       WHERE i.environment_id = $1 AND i.kind = $8 AND i.subject_key = $2 AND i.status IN ('open', 'acknowledged')
         AND i.id IN (SELECT l.incident_id FROM incident_links l WHERE l.environment_id = $1 AND l.provider = $3 AND l.event_id = $4)
       ORDER BY i.id FOR UPDATE)
     UPDATE incidents i SET status = 'resolved', resolved_at = $5, resolved_by = 'auto'
     FROM cand
     WHERE i.id = cand.id AND NOT EXISTS (
       SELECT 1 FROM incident_links l WHERE l.incident_id = i.id AND NOT EXISTS (
         SELECT 1 FROM deliveries d WHERE d.environment_id = l.environment_id AND d.provider = l.provider AND d.event_id = l.event_id
           AND d.signature = 'valid' AND d.outcome = 'processed' AND NOT d.synthetic AND ${STEPS_SATISFY('d', '$6', '$7')}))
     RETURNING i.id`,
    [o.environmentId, o.subjectKey, o.provider, o.eventId, o.now.toISOString(), [...o.rule.steps], [...o.rule.anyOf], stepRuleIncidentKind(o.provider)],
  );
  const ids = r.rows.map((x) => x.id).sort();
  for (const id of ids) await enqueueAlert(tx, id, 'resolved', o.now);
  return ids;
}
