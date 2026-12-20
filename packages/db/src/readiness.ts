// Readiness storage (P1.11): facts for one environment in one query, results upserted. Callers are the dashboard
// (user tx, ownership checked first) and the core worker (project tx). Evaluation itself is pure (packages/shared).
import { evaluateOauth, evaluateReadiness, OUTCOME_SETTLE_MS, PermanentError, type CheckClass, type EnvKind, type ReadinessEvidence, type ReadinessFacts, type ReadinessStatus } from '@signal/shared';
import type { PoolClient } from 'pg';
import { clientOf, type UserTx, type WorkerTx } from './tx';

const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;

async function facts(c: PoolClient, environmentId: string, now: Date, windowMs: number): Promise<ReadinessFacts> {
  const r = await c.query<Record<string, unknown>>(
    `WITH recent AS (
       SELECT delivery_id, signature, outcome, livemode, env_mismatch, first_received_at, steps
       FROM deliveries WHERE environment_id = $1 AND NOT synthetic AND first_received_at >= $2
     ), calls AS (
       SELECT c.timeout_set FROM delivery_calls c JOIN recent r USING (delivery_id) WHERE c.environment_id = $1
     )
     SELECT
       (SELECT last_ping_at FROM env_pings WHERE environment_id = $1) AS last_ping_at,
       (SELECT max(first_received_at) FROM deliveries WHERE environment_id = $1 AND NOT synthetic) AS last_event_at,
       count(*)::int AS recent_events,
       count(*) FILTER (WHERE signature = 'valid')::int AS valid_signatures,
       count(*) FILTER (WHERE signature = 'invalid')::int AS invalid_signatures,
       count(*) FILTER (WHERE signature = 'not_checked' AND outcome IS NOT NULL)::int AS unchecked_signatures,
       count(*) FILTER (WHERE livemode IS NOT NULL)::int AS livemode_reported,
       count(*) FILTER (WHERE env_mismatch)::int AS env_mismatches,
       (SELECT count(*)::int FROM calls) AS calls,
       (SELECT count(*)::int FROM calls WHERE NOT timeout_set) AS calls_without_timeout,
       count(*) FILTER (WHERE outcome IS NOT NULL)::int AS finished,
       count(*) FILTER (WHERE outcome IS NULL AND signature <> 'invalid' AND first_received_at < $3)::int AS unfinished_settled,
       (SELECT count(*)::int FROM incidents WHERE environment_id = $1 AND kind = 'incomplete' AND status IN ('open', 'acknowledged')) AS open_incomplete,
       (SELECT count(*)::int FROM incidents WHERE environment_id = $1 AND status IN ('open', 'acknowledged')
          AND (last_evidence->>'step_code' = 'db_zero_rows' OR last_evidence->>'step_code' LIKE 'db_error:42501%')) AS blocked_writes,
       (SELECT count(*)::int FROM incidents WHERE environment_id = $1 AND kind = 'double_processed' AND status IN ('open', 'acknowledged')) AS open_double_processed,
       max(first_received_at) FILTER (WHERE signature = 'valid') AS last_verified_at,
       count(*) FILTER (WHERE outcome = 'skipped_duplicate')::int AS repeats_skipped,
       (SELECT count(*)::int FROM recent r, jsonb_array_elements(r.steps) s WHERE s->'ok' = 'true'::jsonb AND (s->>'rows')::numeric > 0) AS confirmed_writes,
       (SELECT count(DISTINCT name)::int FROM (SELECT name FROM config_reports WHERE environment_id = $1
          UNION ALL SELECT name FROM config_deploy_reports WHERE environment_id = $1 AND deploy_env <> 'development') s) AS settings_checked,
       (SELECT count(DISTINCT name)::int FROM (
          SELECT c.name FROM config_reports c WHERE c.environment_id = $1 AND NOT c.present AND NOT EXISTS (
            SELECT 1 FROM config_deploy_reports d WHERE d.environment_id = $1 AND d.name = c.name AND d.reported_at >= c.reported_at)
          UNION ALL SELECT name FROM config_deploy_reports WHERE environment_id = $1 AND deploy_env <> 'development' AND NOT present) s) AS settings_missing
     FROM recent`,
    [environmentId, new Date(now.getTime() - windowMs).toISOString(), new Date(now.getTime() - OUTCOME_SETTLE_MS).toISOString()],
  );
  const x = r.rows[0];
  if (!x) throw new Error('readiness query returned no row');
  const n = (k: string): number => Number(x[k]);
  const probe = (await c.query<{ checked_at: Date | null; last_class: CheckClass | null; last_status: number | null; last_error_code: string | null }>(
    `SELECT last_checked_at AS checked_at, last_class, last_status, last_error_code FROM monitors WHERE environment_id = $1 AND kind = 'endpoint_probe'`,
    [environmentId])).rows[0];
  // The checks of workflows B and C: counts of what is open and whether anything was looked at.
  const y = (await c.query<Record<string, number>>(
    `WITH open AS (SELECT kind FROM incidents WHERE environment_id = $1 AND status IN ('open', 'acknowledged'))
     SELECT
       (SELECT count(*)::int FROM config_url_reports WHERE environment_id = $1) AS urls_checked,
       (SELECT count(*)::int FROM open WHERE kind = 'config_url_suspect') AS open_url,
       (SELECT coalesce(sum(total), 0)::int FROM route_stats WHERE environment_id = $1 AND bucket >= $2) AS route_requests,
       (SELECT count(*)::int FROM open WHERE kind IN ('route_slow', 'route_incomplete')) AS open_timeouts,
       (SELECT count(*)::int FROM monitors WHERE environment_id = $1 AND kind = 'cors_check' AND last_class = 'pass') AS cors_passing,
       (SELECT count(*)::int FROM monitors WHERE environment_id = $1 AND kind = 'cors_check' AND last_class = 'fail') AS cors_failing,
       (SELECT count(*)::int FROM open WHERE kind = 'auth_failure_spike') AS open_auth,
       (SELECT count(DISTINCT (method, route))::int FROM route_shapes WHERE environment_id = $1 AND last_seen_at >= $2) AS shaped_routes,
       (SELECT count(*)::int FROM open WHERE kind = 'response_inconsistent') AS open_shapes`,
    [environmentId, new Date(now.getTime() - windowMs).toISOString()])).rows[0];
  if (!y) throw new Error('readiness query returned no row');
  const oauth = (await c.query<{ app_origin: string; redirect_uris: string[]; callback_path: string | null; kind: EnvKind }>(
    `SELECT o.app_origin, o.redirect_uris, o.callback_path, e.kind FROM oauth_configs o JOIN environments e ON e.id = o.environment_id WHERE o.environment_id = $1`,
    [environmentId])).rows[0];
  const redirectsInconsistent = oauth === undefined ? null
    : !evaluateOauth({ appOrigin: oauth.app_origin, redirectUris: oauth.redirect_uris, ...(oauth.callback_path === null ? {} : { callbackPath: oauth.callback_path }) }, oauth.kind).consistent;
  return {
    urlsChecked: Number(y.urls_checked), openUrlIncidents: Number(y.open_url), routeRequests: Number(y.route_requests), openRouteTimeouts: Number(y.open_timeouts),
    corsPassing: Number(y.cors_passing), corsFailing: Number(y.cors_failing), redirectsInconsistent, openAuthSpikes: Number(y.open_auth),
    shapedRoutes: Number(y.shaped_routes), openShapeIncidents: Number(y.open_shapes),
    lastPingAt: iso(x.last_ping_at as Date | null), lastEventAt: iso(x.last_event_at as Date | null), recentEvents: n('recent_events'),
    validSignatures: n('valid_signatures'), invalidSignatures: n('invalid_signatures'), uncheckedSignatures: n('unchecked_signatures'),
    livemodeReported: n('livemode_reported'), envMismatches: n('env_mismatches'), calls: n('calls'), callsWithoutTimeout: n('calls_without_timeout'),
    finished: n('finished'), unfinishedSettled: n('unfinished_settled'), openIncomplete: n('open_incomplete'),
    probe: probe === undefined ? null : { checkedAt: iso(probe.checked_at), class: probe.last_class, status: probe.last_status, errorCode: probe.last_error_code },
    lastVerifiedAt: iso(x.last_verified_at as Date | null), blockedWrites: n('blocked_writes'), confirmedWrites: n('confirmed_writes'),
    settingsChecked: n('settings_checked'), settingsMissing: n('settings_missing'), repeatsSkipped: n('repeats_skipped'), openDoubleProcessed: n('open_double_processed'),
  };
}

export interface StoredReadiness {
  checkId: string;
  status: ReadinessStatus;
  evidence: ReadinessEvidence;
  checkedAt: string;
}

async function evaluateAndStore(c: PoolClient, i: { projectId: string; environmentId: string; now: Date; windowMs: number }): Promise<StoredReadiness[]> {
  const results = evaluateReadiness(await facts(c, i.environmentId, i.now, i.windowMs));
  const checkedAt = i.now.toISOString();
  // One statement for all checks; an older evaluation finishing late never overwrites a newer one.
  await c.query(
    `INSERT INTO readiness_results (project_id, environment_id, check_id, status, evidence, checked_at)
     SELECT $1, $2, x.id, x.status, x.evidence, $4 FROM jsonb_to_recordset($3::jsonb) AS x(id text, status text, evidence jsonb)
     ON CONFLICT (environment_id, check_id) DO UPDATE SET status = EXCLUDED.status, evidence = EXCLUDED.evidence, checked_at = EXCLUDED.checked_at
       WHERE readiness_results.checked_at <= EXCLUDED.checked_at`,
    [i.projectId, i.environmentId, JSON.stringify(results), checkedAt],
  );
  return results.map((r) => ({ checkId: r.id, status: r.status, evidence: r.evidence, checkedAt }));
}

async function environmentOf(c: PoolClient, projectId: string, env: EnvKind): Promise<string> {
  const r = await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [projectId, env]);
  const id = r.rows[0]?.id;
  if (id === undefined) throw new PermanentError('not_found');
  return id;
}

/** On demand from the dashboard. The caller has already asserted project access. */
export async function runReadiness(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date; windowMs: number }): Promise<StoredReadiness[]> {
  const c = clientOf(tx);
  return evaluateAndStore(c, { projectId: i.projectId, environmentId: await environmentOf(c, i.projectId, i.env), now: i.now, windowMs: i.windowMs });
}

export async function listReadiness(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<StoredReadiness[]> {
  const c = clientOf(tx);
  const environmentId = await environmentOf(c, i.projectId, i.env);
  const r = await c.query<{ check_id: string; status: ReadinessStatus; evidence: ReadinessEvidence; checked_at: Date }>(
    'SELECT check_id, status, evidence, checked_at FROM readiness_results WHERE environment_id = $1 ORDER BY check_id', [environmentId]);
  return r.rows.map((x) => ({ checkId: x.check_id, status: x.status, evidence: x.evidence, checkedAt: x.checked_at.toISOString() }));
}

/** After new evidence: one pending job per environment (debounced by the queue's unique key). Same tx as the evidence. */
export async function enqueueReadiness(tx: WorkerTx, i: { projectId: string; environmentId: string; now: Date; delayMs: number }): Promise<void> {
  await clientOf(tx).query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at, max_attempts)
     VALUES ($1, 'readiness', jsonb_build_object('environment_id', $2::text), $2::text, $3, $4, 5)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [i.projectId, i.environmentId, new Date(i.now.getTime() + i.delayMs).toISOString(), i.now.toISOString()],
  );
}

/** Worker side of the job. Safe for retry and duplicates: recomputes from current data and upserts. */
export async function refreshReadiness(tx: WorkerTx, i: { projectId: string; environmentId: string; now: Date; windowMs: number }): Promise<void> {
  await evaluateAndStore(clientOf(tx), i);
}
