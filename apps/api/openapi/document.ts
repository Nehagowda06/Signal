import openapiTS, { astToString } from 'openapi-typescript';
import { createDocument } from 'zod-openapi';
import { alertLinkPaths } from './alert-links';
import { alertPaths } from './alerts';
import { dashboardPaths } from './dashboard';
import { ingestPaths } from './ingest';
import { mePaths } from './me';
import { monitorPaths } from './monitors';
import { diagnosisPaths } from './diagnosis';
import { oauthPaths } from './oauth';
import { stepRulePaths } from './step-rules';
import { projectPaths } from './projects';

/** Repo-relative outputs. Both generated: never hand-edit (`pnpm openapi`). */
export const SPEC_FILE = 'docs/openapi.json';
export const TYPES_FILE = 'src/lib/api-types.d.ts';
export const CLIENT_FILE = 'src/lib/api-client.js';

/** One entry per route file. test/openapi.test.ts fails if a registered route is missing here (or the reverse). */
export const paths = { ...mePaths, ...projectPaths, ...monitorPaths, ...stepRulePaths, ...oauthPaths, ...diagnosisPaths, ...alertPaths, ...dashboardPaths, ...ingestPaths, ...alertLinkPaths };

interface Operation {
  operationId?: string;
  security?: Record<string, unknown>[];
  parameters?: { in?: string }[];
  requestBody?: unknown;
}

/** One method per session operation (the dashboard never calls ingest or token-link routes). No hand-written URLs. */
function client(document: { paths?: Record<string, unknown> }): string {
  const lines: string[] = [];
  for (const [path, methods] of Object.entries(document.paths ?? {})) {
    for (const [method, op] of Object.entries(methods as Record<string, Operation>)) {
      if (op.operationId === undefined || !op.security?.some((s) => 'session' in s)) continue;
      const params = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');
      const query = op.parameters?.some((p) => p.in === 'query') === true;
      const body = op.requestBody !== undefined;
      const args = [...params, ...(query ? ['query'] : []), ...(body ? ['body'] : [])];
      const signature = args.length === 0 ? '()' : `({ ${args.join(', ')} }${params.length === 0 && !body ? ' = {}' : ''})`;
      const url = params.length === 0 ? `'${path}'` : `\`${path.replace(/\{(\w+)\}/g, '${encodeURIComponent($1)}')}\``;
      const options = [...(query ? ['query'] : []), ...(body ? ['body'] : [])];
      lines.push(`  ${op.operationId}: ${signature} => request('${method.toUpperCase()}', ${url}${options.length === 0 ? '' : `, { ${options.join(', ')} }`}),`);
    }
  }
  return [
    `// GENERATED from ${SPEC_FILE} by \`pnpm openapi\`. Do not edit.`,
    '/** @param {(method: string, path: string, options?: { query?: object, body?: object }) => Promise<any>} request */',
    'export const createApi = (request) => ({',
    ...lines,
    '});',
    '',
  ].join('\n');
}

export async function render(): Promise<{ spec: string; types: string; client: string }> {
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
  return { spec, types: `// GENERATED from ${SPEC_FILE} by \`pnpm openapi\`. Do not edit.\n${astToString(ast)}`, client: client(document) };
}
