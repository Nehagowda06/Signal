import { PermanentError, type EnvKind, type OauthSpec } from '@signal/shared';
import { clientOf, type UserTx } from './tx';

// P3.7: declared sign-in redirect settings (dashboard only). Every change enqueues the environment's `config` job in the SAME tx
// (outbox); the job reads the current row, so a replayed or reordered job cannot decide differently.

export interface OauthRecord extends OauthSpec {
  updatedAt: Date;
}

async function environmentOf(tx: UserTx, projectId: string, env: EnvKind): Promise<string> {
  const id = (await clientOf(tx).query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [projectId, env])).rows[0]?.id;
  if (id === undefined) throw new PermanentError('not_found');
  return id;
}

async function enqueue(tx: UserTx, projectId: string, environmentId: string, now: Date): Promise<void> {
  await clientOf(tx).query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'config', jsonb_build_object('environment_id', $2::text), 'config:' || $2::text, $3::timestamptz, $3::timestamptz)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [projectId, environmentId, now.toISOString()],
  );
}

export async function getOauthConfig(tx: UserTx, i: { projectId: string; env: EnvKind }): Promise<OauthRecord | null> {
  const environmentId = await environmentOf(tx, i.projectId, i.env);
  const r = (await clientOf(tx).query<{ app_origin: string; redirect_uris: string[]; callback_path: string | null; updated_at: Date }>(
    'SELECT app_origin, redirect_uris, callback_path, updated_at FROM oauth_configs WHERE environment_id = $1 AND project_id = $2', [environmentId, i.projectId],
  )).rows[0];
  if (r === undefined) return null;
  return { appOrigin: r.app_origin, redirectUris: r.redirect_uris, updatedAt: r.updated_at, ...(r.callback_path === null ? {} : { callbackPath: r.callback_path }) };
}

/** Create or replace (one per environment: the upsert is atomic, so two saves cannot make two rows). */
export async function putOauthConfig(tx: UserTx, i: { projectId: string; env: EnvKind; spec: OauthSpec; now: Date }): Promise<OauthRecord> {
  const environmentId = await environmentOf(tx, i.projectId, i.env);
  await clientOf(tx).query(
    `INSERT INTO oauth_configs AS o (project_id, environment_id, app_origin, redirect_uris, callback_path, updated_at)
     VALUES ($1, $2, $3, $4::text[], $5, $6::timestamptz)
     ON CONFLICT (environment_id) DO UPDATE SET app_origin = EXCLUDED.app_origin, redirect_uris = EXCLUDED.redirect_uris,
       callback_path = EXCLUDED.callback_path, updated_at = EXCLUDED.updated_at`,
    [i.projectId, environmentId, i.spec.appOrigin, i.spec.redirectUris, i.spec.callbackPath ?? null, i.now.toISOString()],
  );
  await enqueue(tx, i.projectId, environmentId, i.now);
  return { ...i.spec, updatedAt: i.now };
}

/** Idempotent: removing nothing is fine. The job then resolves any open incident. */
export async function deleteOauthConfig(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date }): Promise<void> {
  const environmentId = await environmentOf(tx, i.projectId, i.env);
  await clientOf(tx).query('DELETE FROM oauth_configs WHERE environment_id = $1 AND project_id = $2', [environmentId, i.projectId]);
  await enqueue(tx, i.projectId, environmentId, i.now);
}
