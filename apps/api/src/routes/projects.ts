import {
  createApiKey, createProject, deleteProject, listApiKeys, listProjects, renameProject, revokeApiKey, withUserTx,
  type ApiKeyRecord, type Pool, type ProjectRecord,
} from '@signal/db';
import { ENV_KINDS, PermanentError, WORKFLOWS, generateApiKey, hashApiKey, type Clock, type Config } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { pageOf, parseListQuery, windowOf } from '../page';
import { RateLimiter } from '../rate-limit';

// Untrusted text: no control/format chars (rendered as text by the frontend; stored bounded).
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}]+$/u);
// .strict(): body can never smuggle project_id/owner/environment (mass assignment → 400).
export const createProjectBody = z.object({ name: text(80), workflow: z.enum(WORKFLOWS) }).strict();
export const updateProjectBody = z.object({ name: text(80) }).strict();
export const createKeyBody = z.object({ label: text(60) }).strict();
const keyParams = z.object({ projectId: z.uuid(), env: z.enum(ENV_KINDS), keyId: z.uuid().optional() });

function body<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

function params(input: unknown): { projectId: string; env: (typeof ENV_KINDS)[number]; keyId?: string | undefined } {
  const r = keyParams.safeParse(input);
  if (!r.success) throw new PermanentError('not_found'); // bad env/id in path = no such resource
  return r.data;
}

const projectView = (p: ProjectRecord): ProjectRecord => p;
const keyView = (k: ApiKeyRecord): ApiKeyRecord => k;

export function projectRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const keyCreateLimit = new RateLimiter(config.rateLimitKeyCreatePerMinute, 60_000, config.rateLimitMaxKeys, clock);

  scope.get('/v1/projects', { config: { authz: 'dashboard' } }, async (req) => {
    const window = windowOf(parseListQuery(req.query));
    return pageOf(await withUserTx(pool, authOf(req).userId, (tx) => listProjects(tx, window)), projectView);
  });

  scope.post('/v1/projects', { config: { authz: 'dashboard' } }, async (req, reply) => {
    const b = body(createProjectBody, req.body);
    const p = await withUserTx(pool, authOf(req).userId, (tx) => createProject(tx, { ...b, maxProjects: config.maxProjectsPerUser }));
    return reply.status(201).send(projectView(p));
  });

  scope.get('/v1/projects/:projectId', { config: { authz: 'dashboard:project' } }, (req) => projectView(projectOf(req)));

  scope.patch('/v1/projects/:projectId', { config: { authz: 'dashboard:project' } }, async (req) => {
    const b = body(updateProjectBody, req.body);
    return projectView(await withUserTx(pool, authOf(req).userId, (tx) => renameProject(tx, projectOf(req).id, b.name, req.id)));
  });

  scope.delete('/v1/projects/:projectId', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const p = projectOf(req);
    await withUserTx(pool, authOf(req).userId, (tx) => deleteProject(tx, p.id, req.id));
    return reply.status(204).send();
  });

  scope.get('/v1/projects/:projectId/environments/:env/keys', { config: { authz: 'dashboard:project' } }, async (req) => {
    const { env } = params(req.params);
    const window = windowOf(parseListQuery(req.query));
    return pageOf(await withUserTx(pool, authOf(req).userId, (tx) => listApiKeys(tx, projectOf(req).id, env, window)), keyView);
  });

  // Secret returned ONCE here; only its SHA-256 is stored.
  scope.post('/v1/projects/:projectId/environments/:env/keys', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { env } = params(req.params);
    const { userId } = authOf(req);
    const rl = keyCreateLimit.hit(userId);
    if (!rl.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: rl.retryAfterSeconds });
    const b = body(createKeyBody, req.body);
    const key = generateApiKey(env);
    const hash = await hashApiKey(key.raw);
    const rec = await withUserTx(pool, userId, (tx) =>
      createApiKey(tx, { projectId: projectOf(req).id, env, label: b.label, prefix: key.prefix, hash, requestId: req.id }),
    );
    void reply.header('cache-control', 'no-store');
    return reply.status(201).send({ ...keyView(rec), environment: env, secret: key.raw });
  });

  scope.delete('/v1/projects/:projectId/environments/:env/keys/:keyId', { config: { authz: 'dashboard:project' } }, async (req, reply) => {
    const { keyId } = params(req.params);
    if (keyId === undefined) throw new PermanentError('not_found');
    await withUserTx(pool, authOf(req).userId, (tx) => revokeApiKey(tx, projectOf(req).id, keyId, req.id));
    return reply.status(204).send();
  });
}
