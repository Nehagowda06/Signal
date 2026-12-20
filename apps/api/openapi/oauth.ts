import { OAUTH_ISSUES, oauthSpecSchema } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { body, inEnv, json, noContent, resourceErrors, session, time } from './common';

// Response shape mirrors view() in routes/oauth.ts.
const reason = z.enum(['local_host', 'tunnel_host', 'preview_host', 'plain_http']);
const stateSchema = z.strictObject({
  config: z.strictObject({ appOrigin: z.string(), redirectUris: z.array(z.string()), callbackPath: z.string().optional(), updatedAt: time }).nullable(),
  result: z.strictObject({
    consistent: z.boolean(), originIssue: reason.nullable(),
    uris: z.array(z.strictObject({ uri: z.string(), issues: z.array(z.enum(OAUTH_ISSUES)) })),
  }).nullable(),
}).meta({ id: 'OauthConfigState', description: 'What the user declared and whether it agrees with itself. Signal never reads the sign-in provider: this is not a live verification.' });

export const oauthPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/oauth-config': {
    get: { operationId: 'getOauthConfig', security: session, requestParams: { path: inEnv }, responses: { '200': json(stateSchema, 'Declared settings and the comparison'), ...resourceErrors() } },
    put: {
      operationId: 'putOauthConfig', security: session, requestParams: { path: inEnv }, requestBody: body(oauthSpecSchema),
      description: 'Creates or replaces the declared redirect settings of one environment.',
      responses: { '200': json(stateSchema, 'Saved'), ...resourceErrors(400, 413) },
    },
    delete: { operationId: 'deleteOauthConfig', security: session, requestParams: { path: inEnv }, responses: { '204': noContent('Removed (also when there was nothing)'), ...resourceErrors() } },
  },
};
