import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { json, session, sessionErrors, uuid } from './common';

const meSchema = z.strictObject({ id: uuid, email: z.string().nullable() }).meta({ id: 'Me' });

export const mePaths: ZodOpenApiPathsObject = {
  '/v1/me': { get: { operationId: 'getMe', security: session, responses: { '200': json(meSchema, 'Verified caller'), ...sessionErrors() } } },
};
