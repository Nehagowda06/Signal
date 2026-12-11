import openapiTS, { astToString } from 'openapi-typescript';
import { createDocument } from 'zod-openapi';
import { monitorPaths } from './monitors';

/** Repo-relative outputs. Both generated: never hand-edit (`pnpm openapi`). */
export const SPEC_FILE = 'docs/openapi.json';
export const TYPES_FILE = 'src/lib/api-types.d.ts';

export async function render(): Promise<{ spec: string; types: string }> {
  const document = createDocument({
    openapi: '3.1.0',
    info: { title: 'Dashboard API', version: '1' },
    components: { securitySchemes: { session: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths: monitorPaths,
  });
  const spec = `${JSON.stringify(document, null, 2)}\n`;
  const ast = await openapiTS(spec);
  return { spec, types: `// GENERATED from ${SPEC_FILE} by \`pnpm openapi\`. Do not edit.\n${astToString(ast)}` };
}
