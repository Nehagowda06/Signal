import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { auditQuery } from '../src/routes/me';
import { json, session, sessionErrors, time, uuid } from './common';

const meSchema = z.strictObject({ id: uuid, email: z.string().nullable() }).meta({ id: 'Me' });

const auditSchema = z.strictObject({
  id: z.string(), action: z.string(), projectId: uuid.nullable(), targetId: uuid.nullable(), requestId: z.string().nullable(), createdAt: time,
}).meta({ id: 'AuditEntry', description: 'One action by the caller. Strings are untrusted: render as text.' });

export const mePaths: ZodOpenApiPathsObject = {
  '/v1/me': {
    get: { operationId: 'getMe', security: session, responses: { '200': json(meSchema, 'Verified caller'), ...sessionErrors() } },
    delete: {
      operationId: 'deleteMe', security: session,
      responses: { '202': json(z.strictObject({ status: z.literal('scheduled') }), 'Access ended; data removal follows'), ...sessionErrors() },
    },
  },
  '/v1/me/audit-log': {
    get: {
      operationId: 'listMyAuditLog', security: session, requestParams: { query: auditQuery },
      responses: { '200': json(z.strictObject({ items: z.array(auditSchema), nextCursor: z.string().nullable() }), 'Own actions, newest first'), ...sessionErrors(400) },
    },
  },
};
