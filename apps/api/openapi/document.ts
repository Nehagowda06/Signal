import openapiTS, { astToString } from 'openapi-typescript';
import { createDocument } from 'zod-openapi';
import { alertLinkPaths } from './alert-links';
import { alertPaths } from './alerts';
import { dashboardPaths } from './dashboard';
import { ingestPaths } from './ingest';
import { mePaths } from './me';
import { monitorPaths } from './monitors';
import { projectPaths } from './projects';

/** Repo-relative outputs. Both generated: never hand-edit (`pnpm openapi`). */
export const SPEC_FILE = 'docs/openapi.json';
export const TYPES_FILE = 'src/lib/api-types.d.ts';

/** One entry per route file. test/openapi.test.ts fails if a registered route is missing here (or the reverse). */
export const paths = { ...mePaths, ...projectPaths, ...monitorPaths, ...alertPaths, ...dashboardPaths, ...ingestPaths, ...alertLinkPaths };

export async function render(): Promise<{ spec: string; types: string }> {
  const document = createDocument({
    openapi: '3.1.0',
    info: { title: 'Dashboard API', version: '1' },
    components: {
      securitySchemes: {
        session: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        apiKey: { type: 'http', scheme: 'bearer', description: 'Ingest API key. Server-side only.' },
      },
    },
    paths,
  });
  const spec = `${JSON.stringify(document, null, 2)}\n`;
  const ast = await openapiTS(spec);
  return { spec, types: `// GENERATED from ${SPEC_FILE} by \`pnpm openapi\`. Do not edit.\n${astToString(ast)}` };
}
