import { INGEST_LIMITS, ingestRecord } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { apiKey, body, envKind, errorBody, errors, int, json } from './common';

// The route validates the envelope first, then each record on its own: this documents both together.
const ingestBody = z.object({ records: z.array(ingestRecord).min(1).max(INGEST_LIMITS.maxBatch) });
const results = z.array(z.union([
  z.strictObject({ index: int, status: z.literal('accepted') }),
  z.strictObject({ index: int, status: z.literal('rejected'), code: z.literal('invalid_record') }),
]));
const accepted = z.strictObject({ accepted: int, rejected: int, results }).meta({ id: 'IngestAccepted' });
const allRejected = z.strictObject({ error: errorBody, results }).meta({ id: 'IngestRejected' });

export const ingestPaths: ZodOpenApiPathsObject = {
  '/v1/ping': {
    post: {
      operationId: 'ping', security: apiKey,
      responses: { '200': json(z.strictObject({ ok: z.literal(true), environment: envKind }), 'Key works'), ...errors(401, 429, 500, 503) },
    },
  },
  '/v1/ingest': {
    post: {
      operationId: 'ingest', security: apiKey, requestBody: body(ingestBody),
      description: 'Unknown fields are stripped, not rejected. A bad record is rejected on its own.',
      responses: { '202': json(accepted, 'Committed'), '422': json(allRejected, 'No valid records'), ...errors(400, 401, 413, 429, 500, 503) },
    },
  },
};
