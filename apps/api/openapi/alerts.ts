import { INCIDENT_KINDS, MAIL_KINDS, RECIPIENT_STATUSES, UNDELIVERED_REASONS } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { listQuery } from '../src/page';
import { addBody, ruleBody, undeliveredQuery } from '../src/routes/alerts';
import { body, envKind, inEnv, inProject, json, noContent, pageSchema, resourceErrors, session, time, uuid } from './common';

const recipientSchema = z.strictObject({
  id: uuid, email: z.string(), status: z.enum(RECIPIENT_STATUSES), suppressed: z.boolean(), createdAt: time,
  verifiedAt: time.nullable(), mutedAt: time.nullable(),
}).meta({ id: 'AlertRecipient' });
const ruleSchema = z.strictObject({ kind: z.enum(INCIDENT_KINDS), enabled: z.boolean(), default: z.boolean(), overridden: z.boolean() }).meta({ id: 'AlertRule' });
const undeliveredSchema = z.strictObject({
  id: uuid, kind: z.enum(MAIL_KINDS), environment: envKind.nullable(), recipientId: uuid, incidentId: uuid.nullable(),
  reason: z.enum(UNDELIVERED_REASONS), createdAt: time, failedAt: time,
}).meta({ id: 'UndeliveredAlert' });
const byRecipient = z.object({ projectId: uuid, recipientId: uuid });

export const alertPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/alert-recipients': {
    get: {
      operationId: 'listAlertRecipients', security: session, requestParams: { path: inProject, query: listQuery },
      responses: { '200': json(pageSchema(recipientSchema), 'Recipients, oldest first'), ...resourceErrors(400) },
    },
    post: {
      operationId: 'addAlertRecipient', security: session, requestParams: { path: inProject }, requestBody: body(addBody),
      responses: { '201': json(recipientSchema, 'Added; verification mail queued'), '200': json(recipientSchema, 'Address already present'), ...resourceErrors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}/alert-recipients/{recipientId}/resend': {
    post: {
      operationId: 'resendAlertVerification', security: session, requestParams: { path: byRecipient },
      responses: { '202': json(recipientSchema, 'Verification mail queued'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/alert-recipients/{recipientId}': {
    delete: { operationId: 'removeAlertRecipient', security: session, requestParams: { path: byRecipient }, responses: { '204': noContent('Removed'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/alerts/undelivered': {
    get: {
      operationId: 'listUndeliveredAlerts', security: session, requestParams: { path: inProject, query: undeliveredQuery },
      responses: { '200': json(z.strictObject({ items: z.array(undeliveredSchema), nextCursor: z.string().nullable() }), 'Alert mails that will not arrive, newest first'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/alert-rules': {
    get: {
      operationId: 'listAlertRules', security: session, requestParams: { path: inEnv },
      responses: { '200': json(z.strictObject({ items: z.array(ruleSchema) }), 'One rule per incident kind'), ...resourceErrors() },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/alert-rules/{kind}': {
    put: {
      operationId: 'setAlertRule', security: session, requestParams: { path: z.object({ projectId: uuid, env: envKind, kind: z.enum(INCIDENT_KINDS) }) },
      requestBody: body(ruleBody), responses: { '200': json(ruleSchema, 'Updated'), ...resourceErrors(400, 413) },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/alerts/test': {
    post: {
      operationId: 'sendTestAlert', security: session, requestParams: { path: inEnv },
      responses: { '202': json(z.strictObject({ queued: z.literal(true) }), 'Queued'), ...resourceErrors(400) },
    },
  },
};
