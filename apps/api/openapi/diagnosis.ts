import { HYPOTHESIS_CONFIDENCE, HYPOTHESIS_IDS, DIAGNOSIS_SCENARIOS, PROBE_CLASSES } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { probeBody } from '../src/routes/diagnosis';
import { body, inEnv, json, noContent, resourceErrors, session, time } from './common';

// Response shapes mirror probeView() in routes/diagnosis.ts and diagnose() in packages/shared/src/diagnosis.ts.
const probeSchema = z.strictObject({
  configured: z.boolean(), url: z.string().nullable(), class: z.enum(PROBE_CLASSES), status: z.number().int().nullable(),
  checkedAt: time.nullable(), nextRunAt: time.nullable(),
}).meta({
  id: 'EndpointProbe',
  description: 'The endpoint check: one GET at the declared webhook URL. `class` is a heuristic from the status (a GET says little about a POST-only handler). `url` is customer input: show it as text.',
});

const hypothesisSchema = z.strictObject({
  id: z.enum(HYPOTHESIS_IDS), rank: z.number().int(), title: z.string(), basis: z.literal('hypothesis'), confidence: z.enum(HYPOTHESIS_CONFIDENCE),
  evidence: z.array(z.string()), nextAction: z.string(),
}).meta({ id: 'Hypothesis', description: 'A guess that would explain what was observed. Never a finding. `confidence` ranks the guesses, it is not a probability.' });

const diagnosisSchema = z.strictObject({
  generatedAt: time, scenario: z.enum(DIAGNOSIS_SCENARIOS), summary: z.string(),
  observed: z.array(z.strictObject({ label: z.string(), value: z.string() })),
  hypotheses: z.array(hypothesisSchema), notes: z.array(z.string()), cannotKnow: z.array(z.string()), probe: probeSchema,
}).meta({ id: 'Diagnosis', description: '`observed` is evidence (counted by Signal); `hypotheses` are ranked guesses, best first, each with one next action.' });

export const diagnosisPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/diagnosis': {
    get: {
      operationId: 'getDiagnosis', security: session, requestParams: { path: inEnv },
      description: 'Why webhooks may not be arriving, from Signal\'s own data. Computed on every call; nothing is stored.',
      responses: { '200': json(diagnosisSchema, 'The diagnosis'), ...resourceErrors() },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/diagnosis/probe': {
    put: {
      operationId: 'putDiagnosisProbe', security: session, requestParams: { path: inEnv }, requestBody: body(probeBody),
      description: 'Sets the webhook URL the endpoint check fetches (one per environment). The monitor process runs it within a minute or so; it never alerts. 400: not an allowed public URL.',
      responses: { '200': json(probeSchema, 'The endpoint check'), ...resourceErrors(400, 413) },
    },
    delete: {
      operationId: 'deleteDiagnosisProbe', security: session, requestParams: { path: inEnv },
      responses: { '204': noContent('Deleted'), ...resourceErrors() },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/diagnosis/probe/run': {
    post: {
      operationId: 'runDiagnosisProbe', security: session, requestParams: { path: inEnv },
      description: 'Makes the check due now. 202: only scheduled; read the diagnosis again for the result. 429 when the last result is younger than the minimum gap.',
      responses: { '202': json(probeSchema, 'Scheduled'), ...resourceErrors() },
    },
  },
};
