import { readFile } from 'node:fs/promises';
import type { Pool } from '@signal/db';
import { createLogger, parseConfig } from '@signal/shared';
import { describe, expect, it } from 'vitest';
import { paths, render, SPEC_FILE, TYPES_FILE } from '../openapi/document';
import { buildApp } from '../src/app';
import { routeTable } from '../src/authz';

const read = async (p: string): Promise<string> => (await readFile(new URL(`../../../${p}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
/** Process probes: not part of the client contract. */
const UNDOCUMENTED = ['/healthz', '/readyz'];

describe('OpenAPI contract', () => {
  it('committed spec and client types match the code (run `pnpm openapi`)', async () => {
    const out = await render();
    expect(await read(SPEC_FILE)).toBe(out.spec);
    expect(await read(TYPES_FILE)).toBe(out.types.replaceAll('\r\n', '\n'));
  });

  it('documents exactly the routes the app registers', async () => {
    // Registration only: no request runs, so the pool and verifier are never touched.
    const app = buildApp({
      config: parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' }),
      pool: {} as unknown as Pool, logger: createLogger({ level: 'silent', name: 'test' }), verifyToken: () => Promise.reject(new Error('unused')),
    });
    await app.ready();
    const registered = routeTable(app)
      .filter((r) => r.method !== 'HEAD' && !UNDOCUMENTED.includes(r.url))
      .map((r) => `${r.method.toLowerCase()} ${r.url.replace(/:(\w+)/g, '{$1}')}`);
    const documented = Object.entries(paths as Record<string, object>).flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method} ${path}`));
    expect(documented.sort()).toEqual(registered.sort());
    await app.close();
  });
});
