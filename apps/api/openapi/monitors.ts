import { CHECK_CLASSES, ENV_KINDS, ERROR_CODES, MONITOR_STATES, assertionSchema } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { checksQuery, createBody, patchBody } from '../src/routes/monitors';

// Response shapes mirror view()/checkView() in routes/monitors.ts. Strict: openapi-monitors.test.ts parses real
// responses with them, so a field added or dropped on either side fails the build.
const time = z.iso.datetime();
const int = z.number().int();
export const monitorSchema = z.strictObject({
  id: z.uuid(), env: z.enum(ENV_KINDS), name: z.string(), url: z.string(), intervalSeconds: int, timeoutMs: int,
  expectedStatus: z.array(z.strictObject({ from: int, to: int })), latencyThresholdMs: int.nullable(),
  assertions: z.array(assertionSchema), failThreshold: int, recoverThreshold: int, enabled: z.boolean(),
  state: z.enum(MONITOR_STATES), lastCheckedAt: time.nullable(), lastClass: z.enum(CHECK_CLASSES).nullable(),
  lastStatus: int.nullable(), lastMs: int.nullable(), lastErrorCode: z.string().nullable(),
  nextRunAt: time, createdAt: time, updatedAt: time,
}).meta({ id: 'Monitor', description: 'Stored strings are untrusted: render as text.' });
export const monitorListSchema = z.strictObject({ items: z.array(monitorSchema) });
export const checkSchema = z.strictObject({
  id: z.uuid(), checkedAt: time, class: z.enum(CHECK_CLASSES), status: int.nullable(), ms: int.nullable(),
  errorCode: z.string().nullable(), bytes: int.nullable(),
  assertions: z.array(z.strictObject({ i: int, ok: z.boolean(), actual: z.string().optional() })),
  transition: z.enum(['up', 'down']).nullable(),
}).meta({ id: 'MonitorCheck', description: '`actual` is untrusted text from the monitored URL: render as text.' });
export const checkPageSchema = z.strictObject({ items: z.array(checkSchema), nextCursor: z.string().nullable() });
const errorSchema = z.strictObject({
  error: z.strictObject({ code: z.enum(ERROR_CODES), message: z.string(), request_id: z.string() }),
}).meta({ id: 'Error' });

const json = (schema: z.ZodType, description: string) => ({ description, content: { 'application/json': { schema } } });
const errors = (...codes: number[]) => Object.fromEntries([401, 404, 429, 500, 503, ...codes].map((c) => [String(c), json(errorSchema, 'Error')]));
const body = (schema: z.ZodType) => ({ required: true, content: { 'application/json': { schema } } });

const projectId = z.uuid();
const inEnv = z.object({ projectId, env: z.enum(ENV_KINDS) });
const byId = z.object({ projectId, monitorId: z.uuid() });
const security = [{ session: [] }];

export const monitorPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/monitors': {
    get: {
      operationId: 'listMonitors', security, requestParams: { path: inEnv },
      responses: { '200': json(monitorListSchema, 'Monitors of one environment'), ...errors() },
    },
    post: {
      operationId: 'createMonitor', security, requestParams: { path: inEnv }, requestBody: body(createBody),
      responses: { '201': json(monitorSchema, 'Created'), ...errors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}/monitors/{monitorId}': {
    get: {
      operationId: 'getMonitor', security, requestParams: { path: byId },
      responses: { '200': json(monitorSchema, 'Monitor'), ...errors() },
    },
    patch: {
      operationId: 'updateMonitor', security, requestParams: { path: byId }, requestBody: body(patchBody),
      description: 'At least one field required.',
      responses: { '200': json(monitorSchema, 'Updated'), ...errors(400, 413) },
    },
    delete: {
      operationId: 'deleteMonitor', security, requestParams: { path: byId },
      responses: { '204': { description: 'Deleted' }, ...errors() },
    },
  },
  '/v1/projects/{projectId}/monitors/{monitorId}/checks': {
    get: {
      operationId: 'listMonitorChecks', security, requestParams: { path: byId, query: checksQuery },
      responses: { '200': json(checkPageSchema, 'Check history, newest first'), ...errors(400) },
    },
  },
};
