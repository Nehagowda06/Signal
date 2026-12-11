import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { tokenQuery, webhookEvent } from '../src/routes/alert-links';
import { body, errors, html, json } from './common';

// Public: signed-token pages reached from our emails (not called by the dashboard) + our inbound provider webhook.
const link = (verb: string) => {
  const responses = { '200': html('Page'), '400': html('Link not valid'), ...errors(429, 500, 503) };
  return {
    get: { operationId: `show${verb}Page`, security: [], requestParams: { query: tokenQuery }, description: 'Never changes state.', responses },
    post: { operationId: `confirm${verb}`, security: [], requestParams: { query: tokenQuery }, responses },
  };
};
const webhookReply = z.union([
  z.strictObject({ ok: z.literal(true), ignored: z.literal(true) }),
  z.strictObject({ ok: z.literal(true), replayed: z.boolean() }),
]);
const svix = z.object({ 'svix-id': z.string(), 'svix-timestamp': z.string(), 'svix-signature': z.string() });

export const alertLinkPaths: ZodOpenApiPathsObject = {
  '/v1/alerts/verify': link('Verify'),
  '/v1/alerts/mute': link('Mute'),
  '/v1/webhooks/email': {
    post: {
      operationId: 'emailProviderWebhook', security: [], requestParams: { header: svix }, requestBody: body(webhookEvent),
      description: 'Signature verified over the raw body.',
      responses: { '200': json(webhookReply, 'Acknowledged'), ...errors(400, 401, 413, 429, 500, 503) },
    },
  },
};
