import type { EvidenceValue, Finding } from '@signal/shared';
import { enqueueAlert, recordFindings } from './detect';
import type { Pool } from './pool';
import { clientOf, withWorkerTx, type WorkerTx } from './tx';

// P2.5: turn the latest environment-variable reports of one environment into incidents. State-based (reads CURRENT rows, not the job
// payload): jobs of a flapping variable may run in any order and converge. Names only; values never existed here.

export interface ConfigSyncResult {
  opened: number;
  resolved: number;
}

interface Row {
  name: string;
  present: boolean;
  reported_at: Date;
  missing_since: Date | null;
}

/**
 * missing → one incident per variable name; link key = name + start of the missing stretch, so repeated reports of the same stretch
 * are replays (never recount) and a later stretch (after it was set again) opens a NEW incident.
 * present → resolve the live incident of that name (conditional UPDATE: only the winner enqueues the single recovery alert).
 * Same tx as the alert jobs (outbox).
 */
export async function syncConfigIncidents(tx: WorkerTx, environmentId: string, now: Date): Promise<ConfigSyncResult> {
  const c = clientOf(tx);
  const rows = await c.query<Row>(
    'SELECT name, present, reported_at, missing_since FROM config_reports WHERE environment_id = $1 AND project_id = $2 ORDER BY name',
    [environmentId, tx.projectId],
  );
  const result: ConfigSyncResult = { opened: 0, resolved: 0 };
  const findings: Finding[] = [];
  const present: string[] = [];
  for (const r of rows.rows) {
    if (r.present || r.missing_since === null) {
      present.push(r.name);
      continue;
    }
    const evidence: Record<string, EvidenceValue> = { name: r.name, reported_at: r.reported_at.toISOString() };
    findings.push({
      kind: 'env_var_missing', subjectKey: r.name, severity: 'high', basis: 'evidence', confidence: 'high',
      linkKey: `c:${r.name}:${r.missing_since.getTime()}`, provider: 'config', eventId: null, deliveryId: null, seenAt: r.reported_at, evidence,
    });
  }
  if (findings.length > 0) result.opened = (await recordFindings(tx, environmentId, findings, now)).opened;
  if (present.length > 0) {
    const resolved = await c.query<{ id: string }>(
      `UPDATE incidents SET status = 'resolved', resolved_at = $4, resolved_by = 'auto'
       WHERE project_id = $1 AND environment_id = $2 AND kind = 'env_var_missing' AND subject_key = ANY($3::text[]) AND status IN ('open', 'acknowledged')
       RETURNING id`,
      [tx.projectId, environmentId, present, now.toISOString()],
    );
    for (const x of resolved.rows) await enqueueAlert(tx, x.id, 'resolved', now);
    result.resolved = resolved.rows.length;
  }
  return result;
}

/** `config` job body: one project-scoped tx. A deleted environment has no rows → nothing to do. */
export function processConfigJob(pool: Pool, o: { projectId: string; environmentId: string; now: Date }): Promise<ConfigSyncResult> {
  return withWorkerTx(pool, o.projectId, (tx) => syncConfigIncidents(tx, o.environmentId, o.now));
}
