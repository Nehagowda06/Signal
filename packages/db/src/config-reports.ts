import {
  CONFIG_LIMITS, evaluateOauth, looksPublicSecret, oauthReason, PermanentError, urlSuspicion, type DeployEnv, type EnvKind, type EvidenceValue, type Finding, type IncidentKind,
  type UrlReason, type UrlScheme,
} from '@signal/shared';
import { enqueueAlert, recordFindings } from './detect';
import type { Pool } from './pool';
import { clientOf, withWorkerTx, type UserTx, type WorkerTx } from './tx';

// P2.5 + P3.4: turn the latest settings reports of one environment into incidents. State-based (reads CURRENT rows, not the job
// payload): jobs may run in any order and converge. Names, labels and host names only; values never existed here.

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
interface DeployRow extends Row {
  deploy_env: DeployEnv;
}
interface UrlRow {
  deploy_env: DeployEnv;
  label: string;
  host: string;
  scheme: UrlScheme;
  reported_at: Date;
  changed_at: Date;
}

const REASON_TEXT: Readonly<Record<UrlReason, string>> = {
  local_host: 'points at the machine itself (localhost)',
  tunnel_host: 'points at a temporary tunnel',
  preview_host: 'points at a preview or development address',
  plain_http: 'uses http instead of https',
};

type ConfigKind = Extract<IncidentKind, 'env_var_missing' | 'env_public_secret' | 'config_url_suspect' | 'oauth_config_inconsistent'>;

/** A report without a deployment kind is out of date once the same name was reported with one. */
const current = (legacy: readonly Row[], scoped: readonly DeployRow[]): Row[] =>
  legacy.filter((r) => !scoped.some((s) => s.name === r.name && s.reported_at >= r.reported_at));

async function readRows(c: ReturnType<typeof clientOf>, environmentId: string, projectId: string) {
  const at = [environmentId, projectId];
  const legacy = await c.query<Row>('SELECT name, present, reported_at, missing_since FROM config_reports WHERE environment_id = $1 AND project_id = $2 ORDER BY name', at);
  const scoped = await c.query<DeployRow>(
    'SELECT deploy_env, name, present, reported_at, missing_since FROM config_deploy_reports WHERE environment_id = $1 AND project_id = $2 ORDER BY name, deploy_env', at);
  const urls = await c.query<UrlRow>(
    'SELECT deploy_env, label, host, scheme, reported_at, changed_at FROM config_url_reports WHERE environment_id = $1 AND project_id = $2 ORDER BY label, deploy_env', at);
  return { legacy: legacy.rows, scoped: scoped.rows, urls: urls.rows };
}

/**
 * One incident per problem and place. Link keys make repeated reports of the same state replays (never recounted). A state that is
 * no longer reported as wrong resolves its live incident (conditional UPDATE: only the winner enqueues the single recovery alert).
 * A development deployment never opens a "missing" incident. Same tx as the alert jobs (outbox).
 */
export async function syncConfigIncidents(tx: WorkerTx, environmentId: string, now: Date): Promise<ConfigSyncResult> {
  const c = clientOf(tx);
  const env = (await c.query<{ kind: EnvKind }>('SELECT kind FROM environments WHERE id = $1 AND project_id = $2', [environmentId, tx.projectId])).rows[0]?.kind;
  if (env === undefined) return { opened: 0, resolved: 0 };
  const rows = await readRows(c, environmentId, tx.projectId);
  const legacy = current(rows.legacy, rows.scoped);

  const findings: Finding[] = [];
  const clear: Record<ConfigKind, string[]> = { env_var_missing: [], env_public_secret: [], config_url_suspect: [], oauth_config_inconsistent: [] };
  const add = (kind: ConfigKind, subjectKey: string, linkKey: string, seenAt: Date, severity: Finding['severity'], basis: Finding['basis'], evidence: Record<string, EvidenceValue>): void => {
    findings.push({
      kind, subjectKey, linkKey, severity, basis, confidence: basis === 'evidence' ? 'high' : 'medium', provider: 'config', eventId: null, deliveryId: null, seenAt,
      evidence: { ...evidence, reported_at: seenAt.toISOString() },
    });
  };

  // Superseded rows resolve: whatever they said has been replaced by a report that names its deployment.
  clear.env_var_missing.push(...rows.legacy.filter((r) => !legacy.includes(r)).map((r) => r.name));
  const missing = (subject: string, r: Row, extra: Record<string, EvidenceValue>): void => {
    if (r.present || r.missing_since === null) clear.env_var_missing.push(subject);
    else add('env_var_missing', subject, `c:${subject}:${r.missing_since.getTime()}`, r.reported_at, 'high', 'evidence', { name: r.name, ...extra });
  };
  for (const r of legacy) missing(r.name, r, {});
  for (const r of rows.scoped) if (r.deploy_env !== 'development') missing(`${r.deploy_env}:${r.name}`, r, { deploy_env: r.deploy_env });

  const all: (Row & { deploy_env?: DeployEnv })[] = [...legacy, ...rows.scoped];
  for (const name of new Set(all.filter((r) => looksPublicSecret(r.name)).map((r) => r.name))) {
    const set = all.find((r) => r.name === name && r.present);
    if (set === undefined) clear.env_public_secret.push(name);
    else add('env_public_secret', name, `p:${name}`, set.reported_at, 'high', 'hypothesis', { name, ...(set.deploy_env === undefined ? {} : { deploy_env: set.deploy_env }) });
  }

  for (const u of rows.urls) {
    const subject = `${u.deploy_env}:${u.label}`;
    const reason = urlSuspicion({ host: u.host, scheme: u.scheme, deployEnv: u.deploy_env, env });
    if (reason === null) clear.config_url_suspect.push(subject);
    else {
      add('config_url_suspect', subject, `u:${subject}:${u.changed_at.getTime()}`, u.reported_at, 'medium', 'hypothesis',
        { label: u.label, host: u.host, reason: REASON_TEXT[reason], deploy_env: u.deploy_env });
    }
  }

  // P3.7: one declared redirect setting per environment. No row, or one that fits, resolves; a new save is a new occurrence.
  const oauth = (await c.query<{ app_origin: string; redirect_uris: string[]; callback_path: string | null; updated_at: Date }>(
    'SELECT app_origin, redirect_uris, callback_path, updated_at FROM oauth_configs WHERE environment_id = $1 AND project_id = $2', [environmentId, tx.projectId])).rows[0];
  const checked = oauth === undefined ? null : evaluateOauth(
    { appOrigin: oauth.app_origin, redirectUris: oauth.redirect_uris, ...(oauth.callback_path === null ? {} : { callbackPath: oauth.callback_path }) }, env);
  if (oauth === undefined || checked === null || checked.consistent) clear.oauth_config_inconsistent.push('oauth');
  else {
    add('oauth_config_inconsistent', 'oauth', `o:${oauth.updated_at.getTime()}`, oauth.updated_at, 'medium', 'hypothesis',
      { app_origin: oauth.app_origin, registered: [...checked.uris].sort((a, b) => a.issues.length - b.issues.length)[0]?.uri ?? '', reason: oauthReason(checked) });
  }

  const result: ConfigSyncResult = { opened: 0, resolved: 0 };
  if (findings.length > 0) result.opened = (await recordFindings(tx, environmentId, findings, now)).opened;
  for (const [kind, subjects] of Object.entries(clear)) {
    if (subjects.length === 0) continue;
    const resolved = await c.query<{ id: string }>(
      `UPDATE incidents SET status = 'resolved', resolved_at = $4, resolved_by = 'auto'
       WHERE project_id = $1 AND environment_id = $2 AND kind = $5 AND subject_key = ANY($3::text[]) AND status IN ('open', 'acknowledged')
       RETURNING id`,
      [tx.projectId, environmentId, subjects, now.toISOString(), kind],
    );
    for (const x of resolved.rows) await enqueueAlert(tx, x.id, 'resolved', now);
    result.resolved += resolved.rows.length;
  }
  return result;
}

/** `config` job body: one project-scoped tx. A deleted environment has no rows → nothing to do. */
export function processConfigJob(pool: Pool, o: { projectId: string; environmentId: string; now: Date }): Promise<ConfigSyncResult> {
  return withWorkerTx(pool, o.projectId, (tx) => syncConfigIncidents(tx, o.environmentId, o.now));
}

export interface ConfigReportRecord {
  name: string;
  present: boolean;
  reportedAt: Date;
  missingSince: Date | null;
  /** Absent when the app did not say which deployment reported. */
  deployEnv?: DeployEnv;
}

export interface ConfigUrlRecord {
  label: string;
  host: string;
  scheme: UrlScheme;
  deployEnv: DeployEnv;
  reportedAt: Date;
  reason: UrlReason | null;
}

/** Dashboard read (UserTx, RLS owner): missing names and wrong-looking addresses first. Bounded by the caps ingest enforces. */
export async function listConfigState(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<{ items: ConfigReportRecord[]; urls: ConfigUrlRecord[] }> {
  const c = clientOf(tx);
  const environmentId = (await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env])).rows[0]?.id;
  if (environmentId === undefined) throw new PermanentError('not_found');
  const rows = await readRows(c, environmentId, i.projectId);
  const items = [...current(rows.legacy, rows.scoped), ...rows.scoped]
    .map((x): ConfigReportRecord => ({
      name: x.name, present: x.present, reportedAt: x.reported_at, missingSince: x.missing_since,
      ...('deploy_env' in x ? { deployEnv: (x as DeployRow).deploy_env } : {}),
    }))
    .sort((a, b) => Number(a.present) - Number(b.present) || a.name.localeCompare(b.name))
    .slice(0, CONFIG_LIMITS.maxNamesPerEnvironment);
  const urls = rows.urls
    .map((u): ConfigUrlRecord => ({
      label: u.label, host: u.host, scheme: u.scheme, deployEnv: u.deploy_env, reportedAt: u.reported_at,
      reason: urlSuspicion({ host: u.host, scheme: u.scheme, deployEnv: u.deploy_env, env: i.env }),
    }))
    .sort((a, b) => Number(a.reason === null) - Number(b.reason === null) || a.label.localeCompare(b.label));
  return { items, urls };
}

export async function listConfigReports(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<ConfigReportRecord[]> {
  return (await listConfigState(tx, i)).items;
}
