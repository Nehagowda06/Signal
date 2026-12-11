import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { render, SPEC_FILE, TYPES_FILE } from '../openapi/document';

const read = async (p: string): Promise<string> => (await readFile(new URL(`../../../${p}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');

describe('OpenAPI contract', () => {
  it('committed spec and client types match the code (run `pnpm openapi`)', async () => {
    const out = await render();
    expect(await read(SPEC_FILE)).toBe(out.spec);
    expect(await read(TYPES_FILE)).toBe(out.types.replaceAll('\r\n', '\n'));
  });

  it('documents exactly the routes monitors.ts registers', async () => {
    const source = await read('apps/api/src/routes/monitors.ts');
    const registered = [...source.matchAll(/scope\.(get|post|put|patch|delete)\('([^']+)'/g)].map((m) => `${m[1] ?? ''} ${(m[2] ?? '').replace(/:(\w+)/g, '{$1}')}`);
    const spec = JSON.parse((await render()).spec) as { paths: Record<string, Record<string, unknown>> };
    const documented = Object.entries(spec.paths).flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method} ${path}`));
    expect(documented.sort()).toEqual(registered.sort());
  });
});
