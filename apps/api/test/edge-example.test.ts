import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, setupEdgeProof, until, type EdgeProof } from './edge-helpers';

// P2.1 runtime proof: the example Edge Functions send telemetry to the real ingest API, through BOTH import paths.
// CI must have Deno (DENO_BIN); locally the test is skipped without it. Real Supabase Edge runtime: `pnpm smoke:edge`.
const DENO = process.env.DENO_BIN;
const REQUIRED = process.env.CI !== undefined;
const run = promisify(execFile);
const children: ChildProcess[] = [];
let proof: EdgeProof;

const denoEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  DENO_DIR: join(proof.project, '..', 'deno-cache'), NPM_CONFIG_REGISTRY: `http://127.0.0.1:${proof.registryPort}/`, DENO_NO_UPDATE_CHECK: '1',
  ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }), ...extra,
});

describe.skipIf(DENO === undefined && !REQUIRED)('example Edge Functions under Deno', () => {
  beforeAll(async () => {
    expect(DENO !== undefined && existsSync(DENO), 'DENO_BIN must point at Deno (required in CI)').toBe(true);
    proof = await setupEdgeProof();
  }, 240_000);

  afterAll(async () => {
    for (const c of children) {
      if (c.exitCode === null) {
        c.kill();
        await once(c, 'exit');
      }
    }
    await proof.close();
  });

  for (const fn of ['proof-npm', 'proof-file']) {
    it(`${fn}: type-checks, serves, and its delivery reaches ingest`, async () => {
      const entry = join(proof.fnDir(fn), 'index.ts');
      await run(DENO as string, ['check', entry], { cwd: proof.fnDir(fn), env: denoEnv(), timeout: 120_000 });

      const port = await freePort();
      let output = '';
      const child = spawn(DENO as string, ['run', '--allow-net', '--allow-env', '--allow-read', entry], {
        cwd: proof.fnDir(fn), stdio: ['ignore', 'pipe', 'pipe'],
        env: denoEnv({ DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SIGNAL_API_KEY: proof.key, SIGNAL_INGEST_URL: proof.apiUrl }),
      });
      child.stdout.on('data', (d: Buffer) => { output += d.toString(); });
      child.stderr.on('data', (d: Buffer) => { output += d.toString(); });
      children.push(child);

      const before = (await proof.deliveries()).length;
      const res = await until(`${fn} to answer`, () => fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: '{}' }).catch(() => undefined));
      expect(res.status, output).toBe(200);
      expect(await res.json()).toEqual({ ok: true, monitoring: true });

      const row = await until(`${fn} delivery`, async () => {
        const rows = await proof.deliveries();
        return rows.length > before && rows.at(-1)?.outcome !== null ? rows.at(-1) : undefined;
      });
      expect(row).toMatchObject({ provider: 'custom:proof', outcome: 'processed', signature: 'not_checked', sdk_runtime: 'deno' });
      expect(row.steps).toMatchObject([{ name: 'proof_step', ok: true }]);
      if (fn === 'proof-npm') expect(proof.tarballHits()).toBeGreaterThan(0);
    }, 180_000);
  }
});
