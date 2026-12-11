import { WORKFLOWS } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { listQuery } from '../src/page';
import { createKeyBody, createProjectBody, updateProjectBody } from '../src/routes/projects';
import { body, envKind, inEnv, inProject, json, noContent, pageSchema, resourceErrors, session, sessionErrors, time, uuid } from './common';

const projectSchema = z.strictObject({
  id: uuid, name: z.string(), workflow: z.enum(WORKFLOWS), createdAt: time,
  environments: z.array(z.strictObject({ id: uuid, kind: envKind })),
}).meta({ id: 'Project' });
const keyFields = { id: uuid, label: z.string(), prefix: z.string(), createdAt: time, lastUsedAt: time.nullable(), revokedAt: time.nullable() };
const keySchema = z.strictObject(keyFields).meta({ id: 'ApiKey' });
const createdKeySchema = z.strictObject({ ...keyFields, environment: envKind, secret: z.string() })
  .meta({ id: 'CreatedApiKey', description: '`secret` is returned once, here only. Never store or log it.' });

export const projectPaths: ZodOpenApiPathsObject = {
  '/v1/projects': {
    get: {
      operationId: 'listProjects', security: session, requestParams: { query: listQuery },
      responses: { '200': json(pageSchema(projectSchema), 'Own projects, newest first'), ...sessionErrors(400) },
    },
    post: {
      operationId: 'createProject', security: session, requestBody: body(createProjectBody),
      responses: { '201': json(projectSchema, 'Created'), ...sessionErrors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}': {
    get: { operationId: 'getProject', security: session, requestParams: { path: inProject }, responses: { '200': json(projectSchema, 'Project'), ...resourceErrors() } },
    patch: {
      operationId: 'updateProject', security: session, requestParams: { path: inProject }, requestBody: body(updateProjectBody),
      description: 'Rename. The workflow is fixed at create.',
      responses: { '200': json(projectSchema, 'Updated'), ...resourceErrors(400, 413) },
    },
    delete: { operationId: 'deleteProject', security: session, requestParams: { path: inProject }, responses: { '204': noContent('Deleted'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/keys': {
    get: {
      operationId: 'listApiKeys', security: session, requestParams: { path: inEnv, query: listQuery },
      responses: { '200': json(pageSchema(keySchema), 'Keys of one environment, newest first'), ...resourceErrors(400) },
    },
    post: {
      operationId: 'createApiKey', security: session, requestParams: { path: inEnv }, requestBody: body(createKeyBody),
      responses: { '201': json(createdKeySchema, 'Created; secret shown once'), ...resourceErrors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/keys/{keyId}': {
    delete: {
      operationId: 'revokeApiKey', security: session, requestParams: { path: z.object({ projectId: uuid, env: envKind, keyId: uuid }) },
      responses: { '204': noContent('Revoked'), ...resourceErrors() },
    },
  },
};
