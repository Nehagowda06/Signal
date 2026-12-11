import { PermanentError, type Basis, type Confidence, type IncidentKind, type Severity } from '@signal/shared';
import { clientOf, type UserTx } from './tx';

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';

export interface IncidentRecord {
  id: string;
  projectId: string;
  environmentId: string;
  kind: IncidentKind;
  subjectKey: string;
  severity: Severity;
  basis: Basis;
  confidence: Confidence;
  status: IncidentStatus;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastEvidence: Record<string, unknown> | null;
  acknowledgedAt: Date | null;
  resolvedAt: Date | null;
  resolvedBy: 'auto' | 'user' | null;
  previousIncidentId: string | null;
}

interface Row {
  id: string; project_id: string; environment_id: string; kind: IncidentKind; subject_key: string; severity: Severity;
  basis: Basis; confidence: Confidence; status: IncidentStatus; occurrence_count: number; first_seen_at: Date; last_seen_at: Date;
  last_evidence: Record<string, unknown> | null; acknowledged_at: Date | null; resolved_at: Date | null;
  resolved_by: 'auto' | 'user' | null; previous_incident_id: string | null;
}

const COLS = `id, project_id, environment_id, kind, subject_key, severity, basis, confidence, status, occurrence_count, first_seen_at,
  last_seen_at, last_evidence, acknowledged_at, resolved_at, resolved_by, previous_incident_id`;

const toRecord = (r: Row): IncidentRecord => ({
  id: r.id, projectId: r.project_id, environmentId: r.environment_id, kind: r.kind, subjectKey: r.subject_key, severity: r.severity,
  basis: r.basis, confidence: r.confidence, status: r.status, occurrenceCount: r.occurrence_count, firstSeenAt: r.first_seen_at,
  lastSeenAt: r.last_seen_at, lastEvidence: r.last_evidence, acknowledgedAt: r.acknowledged_at, resolvedAt: r.resolved_at,
  resolvedBy: r.resolved_by, previousIncidentId: r.previous_incident_id,
});

/** Own incident (RLS: owner only). Not owned / unknown → not_found (404, never 403). */
export async function getIncident(tx: UserTx, id: string): Promise<IncidentRecord> {
  const r = await clientOf(tx).query<Row>(`SELECT ${COLS} FROM incidents WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) throw new PermanentError('not_found');
  return toRecord(row);
}

/** open → acknowledged. Idempotent: already acknowledged/resolved → unchanged record. */
export async function acknowledgeIncident(tx: UserTx, id: string, now: Date): Promise<IncidentRecord> {
  await clientOf(tx).query(
    `UPDATE incidents SET status = 'acknowledged', acknowledged_at = $2 WHERE id = $1 AND status = 'open'`,
    [id, now.toISOString()],
  );
  return getIncident(tx, id);
}

/**
 * open|acknowledged → resolved (by user) + recovery alert job in the SAME tx. Conditional UPDATE: if auto-resolve
 * (or another request) won the race, nothing changes and NO second alert is enqueued (1 recovery per incident).
 */
export async function resolveIncident(tx: UserTx, id: string, now: Date): Promise<IncidentRecord> {
  const c = clientOf(tx);
  const r = await c.query<{ project_id: string }>(
    `UPDATE incidents SET status = 'resolved', resolved_at = $2, resolved_by = 'user'
     WHERE id = $1 AND status IN ('open', 'acknowledged') RETURNING project_id`,
    [id, now.toISOString()],
  );
  const won = r.rows[0];
  if (won) {
    await c.query(
      `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
       VALUES ($1, 'alert', jsonb_build_object('incident_id', $2::text, 'transition', 'resolved'), 'incident:' || $2::text || ':resolved', $3, $3)
       ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
      [won.project_id, id, now.toISOString()],
    );
  }
  return getIncident(tx, id);
}
