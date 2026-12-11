import { STEP_RULE_SOURCES } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { putBody } from '../src/routes/step-rules';
import { body, envKind, inEnv, json, noContent, resourceErrors, session, time, uuid } from './common';

// Response shape mirrors view() in routes/step-rules.ts.
const ruleSchema = z.strictObject({
  id: uuid, env: envKind, provider: z.string(), eventType: z.string(), steps: z.array(z.string()), anyOf: z.array(z.string()),
  enabled: z.boolean(), source: z.enum(STEP_RULE_SOURCES), createdAt: time, updatedAt: time,
}).meta({
  id: 'StepRule',
  description: 'A processed delivery of this event type must report every step in `steps` as ok, and one of `anyOf` when it is not empty. `source` auto = switched on by a starter step name; user = set here. `eventType` is exact or a family `prefix.*`.',
});
const byId = z.object({ projectId: uuid, ruleId: uuid });

export const stepRulePaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/step-rules': {
    get: {
      operationId: 'listStepRules', security: session, requestParams: { path: inEnv },
      responses: { '200': json(z.strictObject({ items: z.array(ruleSchema) }), 'Rules of one environment'), ...resourceErrors() },
    },
    post: {
      operationId: 'putStepRule', security: session, requestParams: { path: inEnv }, requestBody: body(putBody),
      description: 'Creates or replaces the rule of (provider, event type); the rule becomes user-owned. At least one step in `steps` or `anyOf`. To keep a rule off, send enabled=false. 409: the per-environment limit is reached.',
      responses: { '200': json(ruleSchema, 'The rule'), ...resourceErrors(400, 409, 413) },
    },
  },
  '/v1/projects/{projectId}/step-rules/{ruleId}': {
    delete: {
      operationId: 'deleteStepRule', security: session, requestParams: { path: byId },
      description: 'Removes the rule: the default returns (a starter step name seen again adds an auto rule). To keep a rule off, put it with enabled=false instead.',
      responses: { '204': noContent('Deleted'), ...resourceErrors() },
    },
  },
};
