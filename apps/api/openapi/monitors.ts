import { CHECK_CLASSES, MONITOR_STATES, assertionSchema, corsSpecSchema } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { listQuery } from '../src/page';
import { checksQuery, createBody, patchBody } from '../src/routes/monitors';
import { body, envKind, inEnv, int, json, noContent, pageSchema, resourceErrors, session, time, uuid } from './common';

// Response shapes mirror view()/checkView() in routes/monitors.ts.
const monitorSchema = z.strictObject({
  id: uuid, env: envKind, name: z.string(), url: z.string(), intervalSeconds: int, timeoutMs: int,
  expectedStatus: z.array(z.strictObject({ from: int, to: int })), latencyThresholdMs: int.nullable(),
  assertions: z.array(assertionSchema), cors: corsSpecSchema.optional(), failThreshold: int, recoverThreshold: int, enabled: z.boolean(),
  state: z.enum(MONITOR_STATES), lastCheckedAt: time.nullable(), lastClass: z.enum(CHECK_CLASSES).nullable(),
  lastStatus: int.nullable(), lastMs: int.nullable(), lastErrorCode: z.string().nullable(),
  nextRunAt: time, createdAt: time, updatedAt: time,
}).meta({ id: 'Monitor', description: 'Stored strings are untrusted: render as text.' });
const checkSchema = z.strictObject({
  id: uuid, checkedAt: time, class: z.enum(CHECK_CLASSES), status: int.nullable(), ms: int.nullable(),
  errorCode: z.string().nullable(), bytes: int.nullable(),
  assertions: z.array(z.strictObject({ i: int, ok: z.boolean(), actual: z.string().optional() })),
  transition: z.enum(['up', 'down']).nullable(),
}).meta({ id: 'MonitorCheck', description: '`actual` is untrusted text from the monitored URL: render as text.' });
const byId = z.object({ projectId: uuid, monitorId: uuid });

export const monitorPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/monitors': {
    get: {
      operationId: 'listMonitors', security: session, requestParams: { path: inEnv, query: listQuery },
      responses: { '200': json(pageSchema(monitorSchema), 'Monitors of one environment, oldest first'), ...resourceErrors(400) },
    },
    post: {
      operationId: 'createMonitor', security: session, requestParams: { path: inEnv }, requestBody: body(createBody),
      responses: { '201': json(monitorSchema, 'Created'), ...resourceErrors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}/monitors/{monitorId}': {
    get: {
      operationId: 'getMonitor', security: session, requestParams: { path: byId },
      responses: { '200': json(monitorSchema, 'Monitor'), ...resourceErrors() },
    },
    patch: {
      operationId: 'updateMonitor', security: session, requestParams: { path: byId }, requestBody: body(patchBody),
      description: 'At least one field required.',
      responses: { '200': json(monitorSchema, 'Updated'), ...resourceErrors(400, 413) },
    },
    delete: {
      operationId: 'deleteMonitor', security: session, requestParams: { path: byId },
      responses: { '204': noContent('Deleted'), ...resourceErrors() },
    },
  },
  '/v1/projects/{projectId}/monitors/{monitorId}/run': {
    post: {
      operationId: 'runMonitor', security: session, requestParams: { path: byId },
      description: 'Schedules a check now; the result appears in the check history. 400: monitor disabled. 429: checked too recently.',
      responses: { '202': json(monitorSchema, 'Scheduled'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/monitors/{monitorId}/checks': {
    get: {
      operationId: 'listMonitorChecks', security: session, requestParams: { path: byId, query: checksQuery },
      responses: { '200': json(z.strictObject({ items: z.array(checkSchema), nextCursor: z.string().nullable() }), 'Check history, newest first'), ...resourceErrors(400) },
    },
  },
};
