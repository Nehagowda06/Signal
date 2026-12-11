import { ENV_KINDS, ERROR_CODES } from '@signal/shared';
import { z } from 'zod';

// Response schemas are strict: test/openapi-contract.test.ts parses real responses with them.
export const time = z.iso.datetime();
export const int = z.number().int();
export const uuid = z.uuid();
export const envKind = z.enum(ENV_KINDS);

export const errorBody = z.strictObject({ code: z.enum(ERROR_CODES), message: z.string(), request_id: z.string() });
const errorSchema = z.strictObject({ error: errorBody }).meta({ id: 'Error' });

export const json = (schema: z.ZodType, description: string) => ({ description, content: { 'application/json': { schema } } });
export const html = (description: string) => ({ description, content: { 'text/html': { schema: z.string() } } });
export const body = (schema: z.ZodType) => ({ required: true, content: { 'application/json': { schema } } });
export const noContent = (description: string) => ({ description });
export const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [String(c), json(errorSchema, 'Error')]));
/** Any session route: bad or missing JWT, rate limit, server or dependency failure. */
export const sessionErrors = (...extra: number[]) => errors(401, 429, 500, 503, ...extra);
/** Session route addressing a resource: also 404 (unknown and not-owned look the same). */
export const resourceErrors = (...extra: number[]) => sessionErrors(404, ...extra);

/** One keyset page. */
export const pageSchema = (item: z.ZodType) => z.strictObject({ items: z.array(item), nextCursor: z.string().nullable() });

export const session = [{ session: [] }];
export const apiKey = [{ apiKey: [] }];

export const inProject = z.object({ projectId: uuid });
export const inEnv = z.object({ projectId: uuid, env: envKind });
