import {
  DIAGNOSIS_WINDOW_MS, PermanentError, PROBE_EXPECTED_STATUS, PROBE_INTERVAL_S, type CheckClass, type DiagnosisFacts, type EnvKind, type ProbeFacts,
} from '@signal/shared';
import { createMonitor, deleteMonitor, runMonitorNow, updateMonitor } from './monitors';
import { clientOf, type UserTx } from './tx';

// "Webhook not triggering" diagnosis storage (P2.6), dashboard side (UserTx, RLS: owner only; the caller asserted project access).
// Facts come from our own tables in a fixed number of statements. The probe is a `monitors` row of kind endpoint_probe (one per environment).

/** Cap for the "ever received" count: the diagnosis only needs zero or not, and a project may hold many deliveries. */
const EVER_CAP = 1000;

interface FactsRow {
  env_id: string | null; other_id: string | null; sdk_ping_at: Date | null; ever: number; last_event_at: Date | null; other_events: number;
  valid: number; invalid: number; unchecked: number; mismatches: number; processed: number; failed: number; env_missing: number;
}

interface ProbeRow { checked_at: Date | null; last_class: CheckClass | null; last_status: number | null; last_error_code: string | null }

/** One statement for the counts, one for the probe. Window = DIAGNOSIS_WINDOW_MS. Synthetic (test-button) events never count. */
export async function loadDiagnosisFacts(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date }): Promise<DiagnosisFacts> {
  const c = clientOf(tx);
  // Query: deliveries_recent (environment_id, first_received_at DESC) for the window and the last event; incidents_live_subject for env_var_missing.
  const r = await c.query<FactsRow>(
    `WITH me AS (SELECT id FROM environments WHERE project_id = $1 AND kind = $2),
          other AS (SELECT id FROM environments WHERE project_id = $1 AND kind <> $2)
     SELECT
       (SELECT id FROM me) AS env_id, (SELECT id FROM other) AS other_id,
       (SELECT last_ping_at FROM env_pings WHERE environment_id = (SELECT id FROM me)) AS sdk_ping_at,
       (SELECT count(*)::int FROM (SELECT 1 FROM deliveries WHERE environment_id = (SELECT id FROM me) AND NOT synthetic LIMIT ${EVER_CAP}) x) AS ever,
       (SELECT first_received_at FROM deliveries WHERE environment_id = (SELECT id FROM me) AND NOT synthetic ORDER BY first_received_at DESC LIMIT 1) AS last_event_at,
       (SELECT count(*)::int FROM (SELECT 1 FROM deliveries WHERE environment_id = (SELECT id FROM other) AND NOT synthetic LIMIT ${EVER_CAP}) x) AS other_events,
       w.valid, w.invalid, w.unchecked, w.mismatches, w.processed, w.failed,
       (SELECT count(*)::int FROM incidents WHERE environment_id = (SELECT id FROM me) AND kind = 'env_var_missing' AND status IN ('open', 'acknowledged')) AS env_missing
     FROM (
       SELECT
         count(*) FILTER (WHERE signature = 'valid')::int AS valid,
         count(*) FILTER (WHERE signature = 'invalid')::int AS invalid,
         count(*) FILTER (WHERE signature = 'not_checked')::int AS unchecked,
         count(*) FILTER (WHERE env_mismatch)::int AS mismatches,
         count(*) FILTER (WHERE outcome = 'processed')::int AS processed,
         count(*) FILTER (WHERE outcome = 'failed')::int AS failed
       FROM deliveries WHERE environment_id = (SELECT id FROM me) AND NOT synthetic AND first_received_at >= $3
     ) w`,
    [i.projectId, i.env, new Date(i.now.getTime() - DIAGNOSIS_WINDOW_MS).toISOString()],
  );
  const x = r.rows[0];
  if (!x || x.env_id === null) throw new PermanentError('not_found');
  const probe = await getProbeRow(tx, x.env_id);
  return {
    env: i.env, now: i.now.toISOString(), sdkPingAt: x.sdk_ping_at?.toISOString() ?? null, eventsEver: x.ever, lastEventAt: x.last_event_at?.toISOString() ?? null,
    otherModeEvents: x.other_events, validSignatures: x.valid, invalidSignatures: x.invalid, uncheckedSignatures: x.unchecked, envMismatches: x.mismatches,
    processed: x.processed, failed: x.failed, openEnvVarMissing: x.env_missing,
    probe: probe === null ? null : { checkedAt: probe.checked_at?.toISOString() ?? null, class: probe.last_class, status: probe.last_status, errorCode: probe.last_error_code },
  };
}

async function getProbeRow(tx: UserTx, environmentId: string): Promise<ProbeRow | null> {
  const r = await clientOf(tx).query<ProbeRow>(
    `SELECT last_checked_at AS checked_at, last_class, last_status, last_error_code FROM monitors WHERE environment_id = $1 AND kind = 'endpoint_probe'`,
    [environmentId],
  );
  return r.rows[0] ?? null;
}

export interface ProbeView {
  url: string;
  enabled: boolean;
  checked: ProbeFacts;
  nextRunAt: Date;
}

interface ProbeFull { id: string; url: string; enabled: boolean; next_run_at: Date; checked_at: Date | null; last_class: CheckClass | null; last_status: number | null; last_error_code: string | null }

async function probeOf(tx: UserTx, projectId: string, env: EnvKind): Promise<ProbeFull | null> {
  const r = await clientOf(tx).query<ProbeFull>(
    `SELECT m.id, m.url, m.enabled, m.next_run_at, m.last_checked_at AS checked_at, m.last_class, m.last_status, m.last_error_code
     FROM monitors m JOIN environments e ON e.id = m.environment_id AND e.project_id = m.project_id
     WHERE m.project_id = $1 AND e.kind = $2 AND m.kind = 'endpoint_probe'`,
    [projectId, env],
  );
  return r.rows[0] ?? null;
}

const toView = (p: ProbeFull): ProbeView => ({
  url: p.url, enabled: p.enabled, nextRunAt: p.next_run_at,
  checked: { checkedAt: p.checked_at?.toISOString() ?? null, class: p.last_class, status: p.last_status, errorCode: p.last_error_code },
});

export async function getProbe(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<ProbeView | null> {
  const p = await probeOf(tx, i.projectId, i.env);
  return p === null ? null : toView(p);
}

/**
 * Set the probe URL (create, or change the URL of the existing one). Safe for double submit and parallel requests: the per-project
 * advisory lock (same key as monitor creation) serializes them, and the partial unique index is the backstop. A changed URL resets
 * the result and runs the probe now (updateMonitor); the same URL again changes nothing.
 * The probe judges nothing: any HTTP answer is a pass (PROBE_EXPECTED_STATUS), so only "no answer" can fail, and it alerts nobody.
 */
export async function putProbe(
  tx: UserTx, i: { projectId: string; env: EnvKind; url: string; host: string; timeoutMs: number; intervalSeconds: number; now: Date; requestId?: string | undefined },
): Promise<ProbeView> {
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [`monitors:${i.projectId}`]);
  const cur = await probeOf(tx, i.projectId, i.env);
  if (cur === null) {
    await createMonitor(tx, {
      projectId: i.projectId, env: i.env, kind: 'endpoint_probe', maxMonitors: Number.MAX_SAFE_INTEGER, now: i.now, requestId: i.requestId,
      config: {
        name: 'Webhook endpoint check', url: i.url, host: i.host, intervalSeconds: Math.max(i.intervalSeconds, PROBE_INTERVAL_S), timeoutMs: i.timeoutMs,
        expectedStatus: PROBE_EXPECTED_STATUS.map((s) => ({ ...s })), latencyThresholdMs: null, assertions: [], failThreshold: 1, recoverThreshold: 1, enabled: true,
      },
    });
  } else if (cur.url !== i.url) {
    await updateMonitor(tx, { projectId: i.projectId, id: cur.id, patch: { url: i.url, host: i.host, enabled: true }, now: i.now, requestId: i.requestId });
  }
  const p = await probeOf(tx, i.projectId, i.env);
  if (p === null) throw new Error('probe missing after put');
  return toView(p);
}

/** Make the probe due now ("check again"). Same guards as run-now of a monitor: a result younger than minGapSeconds is refused. */
export async function runProbeNow(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date; minGapSeconds: number }): Promise<ProbeView> {
  const p = await probeOf(tx, i.projectId, i.env);
  if (p === null) throw new PermanentError('not_found');
  await runMonitorNow(tx, { projectId: i.projectId, id: p.id, now: i.now, minGapSeconds: i.minGapSeconds });
  const after = await probeOf(tx, i.projectId, i.env);
  if (after === null) throw new PermanentError('not_found');
  return toView(after);
}

export async function deleteProbe(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date; requestId?: string | undefined }): Promise<void> {
  const p = await probeOf(tx, i.projectId, i.env);
  if (p === null) throw new PermanentError('not_found');
  await deleteMonitor(tx, { projectId: i.projectId, id: p.id, now: i.now, requestId: i.requestId });
}
