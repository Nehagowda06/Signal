import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CLIENT_FILE, render } from '../openapi/document';

const read = async (p: string): Promise<string> => (await readFile(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8')).replace(/\r\n/g, '\n');

describe('generated dashboard client', () => {
  it('is up to date (`pnpm openapi`) and covers session operations only', async () => {
    const { client } = await render();
    expect(await read(CLIENT_FILE)).toBe(client);
    expect(client).toContain('listProjects:');
    for (const op of ['ingest:', 'ping:', 'confirmMute:', 'emailProviderWebhook:']) expect(client).not.toContain(`  ${op}`);
  });
});
