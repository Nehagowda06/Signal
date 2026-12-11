import { PermanentError, type EnvKind, type Workflow } from '@signal/shared';
import { page, stamp, type PageWindow, type Paged } from './dashboard';
import { appendAudit } from './users';
import { clientOf, type UserTx } from './tx';

export interface EnvironmentRecord {
  id: string;
  kind: EnvKind;
}

export interface ProjectRecord {
  id: string;
  name: string;
  workflow: Workflow;
  createdAt: Date;
  environments: EnvironmentRecord[];
}

interface ProjectRow {
  id: string;
  name: string;
  workflow: Workflow;
  created_at: Date;
  environments: EnvironmentRecord[] | null;
}

// One query, no N+1: environments aggregated per project.
const SELECT_PROJECT = `
  SELECT p.id, p.name, p.workflow, p.created_at,
         (SELECT json_agg(json_build_object('id', e.id, 'kind', e.kind) ORDER BY e.kind DESC)
            FROM environments e WHERE e.project_id = p.id) AS environments
  FROM projects p`;

const toRecord = (r: ProjectRow): ProjectRecord => ({ id: r.id, name: r.name, workflow: r.workflow, createdAt: r.created_at, environments: r.environments ?? [] });

/**
 * THE choke point (assertProjectAccess): every project-scoped dashboard route goes through this.
 * RLS limits visibility to the caller's own projects; not owned / deleted / unknown → same not_found (404, never 403).
 */
export async function assertProjectAccess(tx: UserTx, projectId: string): Promise<ProjectRecord> {
  const r = await clientOf(tx).query<ProjectRow>(`${SELECT_PROJECT} WHERE p.id = $1 AND p.deleted_at IS NULL`, [projectId]);
  const row = r.rows[0];
  if (!row) throw new PermanentError('not_found');
  return toRecord(row);
}

/** Own live projects, newest first: the first `limit`, or one keyset window. */
export function listProjects(tx: UserTx, limit: number): Promise<ProjectRecord[]>;
export function listProjects(tx: UserTx, window: PageWindow): Promise<Paged<ProjectRecord>>;
export async function listProjects(tx: UserTx, w: number | PageWindow): Promise<ProjectRecord[] | Paged<ProjectRecord>> {
  const window: PageWindow = typeof w === 'number' ? { limit: w } : w;
  const r = await clientOf(tx).query<ProjectRow & { cur_at: string; cur_id: string }>(
    `SELECT s.*, ${stamp('s.created_at')} AS cur_at, s.id::text AS cur_id FROM (${SELECT_PROJECT} WHERE p.deleted_at IS NULL) s
     WHERE ($1::timestamptz IS NULL OR (s.created_at, s.id) < ($1::timestamptz, $2::uuid))
     ORDER BY s.created_at DESC, s.id DESC LIMIT $3`,
    [window.after?.at ?? null, window.after?.id ?? null, window.limit + 1],
  );
  const paged = page(r.rows, window.limit, toRecord);
  return typeof w === 'number' ? paged.items : paged;
}

/**
 * Project + Test + Live environments in ONE tx. Quota check serialized per user (advisory lock on user id)
 * → concurrent creates cannot exceed the limit. Retry/duplicate: a replayed request just creates a second
 * project (no idempotency key by design) and hits the quota.
 */
export async function createProject(tx: UserTx, input: { name: string; workflow: Workflow; maxProjects: number }): Promise<ProjectRecord> {
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [`projects:${tx.userId}`]);
  // Under the same lock as deleteAccount: an account being deleted gets no new project.
  const gone = await c.query('SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NOT NULL', [tx.userId]);
  if (gone.rowCount !== 0) throw new PermanentError('unauthenticated');
  const count = await c.query<{ n: string }>('SELECT count(*) AS n FROM projects WHERE owner_id = $1 AND deleted_at IS NULL', [tx.userId]);
  if (Number(count.rows[0]?.n) >= input.maxProjects) throw new PermanentError('limit_reached');
  const p = await c.query<{ id: string }>('INSERT INTO projects (owner_id, name, workflow) VALUES ($1, $2, $3) RETURNING id', [tx.userId, input.name, input.workflow]);
  const id = p.rows[0]?.id;
  if (id === undefined) throw new Error('project insert returned no row');
  await c.query("INSERT INTO environments (project_id, kind) VALUES ($1, 'test'), ($1, 'live')", [id]);
  return assertProjectAccess(tx, id);
}

/** Rename only (workflow is fixed at create). Safe for retry: same name → same state. */
export async function renameProject(tx: UserTx, projectId: string, name: string, requestId?: string): Promise<ProjectRecord> {
  const r = await clientOf(tx).query('UPDATE projects SET name = $2 WHERE id = $1 AND deleted_at IS NULL', [projectId, name]);
  if (r.rowCount === 0) throw new PermanentError('not_found');
  await appendAudit(tx, { action: 'project.update', requestId, projectId, targetId: projectId });
  return assertProjectAccess(tx, projectId);
}

/**
 * Soft delete: hidden at once, keys revoked at once (same tx). Physical purge of tenant data runs async in
 * bounded batches in worker_core (maintenance.ts). Safe for retry: already deleted → not_found.
 */
export async function deleteProject(tx: UserTx, projectId: string, requestId?: string): Promise<void> {
  const c = clientOf(tx);
  const d = await c.query('UPDATE projects SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [projectId]);
  if (d.rowCount === 0) throw new PermanentError('not_found');
  await c.query('UPDATE api_keys SET revoked_at = now() WHERE project_id = $1 AND revoked_at IS NULL', [projectId]);
  await appendAudit(tx, { action: 'project.delete', requestId, projectId, targetId: projectId });
}
