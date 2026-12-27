import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEY, kinds, ofKind, startStub, stripeEvent, type Stub } from './helpers';

// Async spawn: the stub server lives in THIS process, so a blocking spawnSync would deadlock the request.
const run = promisify(execFile);
// fileURLToPath, not .pathname: .pathname keeps a leading "/" before a Windows drive letter, which breaks cwd/spawn there.
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = `${root}dist/`;
// CI installs every runtime (setup-node/deno/bun); locally a missing runtime is skipped, in CI it is a failure.
const REQUIRED = process.env.CI !== undefined;
const find = (envVar: string, fallbacks: string[]): string | undefined => [process.env[envVar], ...fallbacks].find((p): p is string => p !== undefined && existsSync(p));
const RUNTIMES: { name: string; bin: string | undefined; args: (script: string, ...a: string[]) => string[] }[] = [
  { name: 'node (current)', bin: process.execPath, args: (s, ...a) => [s, ...a] },
  { name: 'node 20', bin: find('NODE20_BIN', ['/tmp/node20/node_modules/.bin/node']), args: (s, ...a) => [s, ...a] },
  { name: 'node 24', bin: find('NODE24_BIN', ['/tmp/node24/node_modules/.bin/node']), args: (s, ...a) => [s, ...a] },
  { name: 'bun', bin: find('BUN_BIN', ['/root/.bun/bin/bun']), args: (s, ...a) => ['run', s, ...a] },
  { name: 'deno', bin: find('DENO_BIN', ['/tmp/denobin/node_modules/.bin/deno']), args: (s, ...a) => ['run', '--allow-net', '--allow-read', s, ...a] },
];

let stub: Stub;
beforeAll(async () => {
  execFileSync(process.execPath, [`${root}scripts/build.mjs`], { cwd: root, stdio: 'pipe' });
  stub = await startStub();
}, 60_000); // the build runs in a child process: slower than the 10 s default when other suites run too
afterAll(async () => {
  await stub.close();
});

describe('runtime matrix (real runtimes run the BUILT single-file bundle)', () => {
  for (const rt of RUNTIMES) {
    it.skipIf(rt.bin === undefined && !REQUIRED)(`${rt.name}: verify/step/fetch/ping/test event, original error identity, contract-valid records`, async () => {
      expect(rt.bin, `${rt.name} not installed (required in CI)`).toBeDefined();
      stub.records.length = 0;
      stub.invalid.length = 0;
      const r = await run(rt.bin as string, rt.args(`${root}test/runtime-smoke.mjs`, pathToFileURL(`${dist}signal-sdk.mjs`).href, stub.url, KEY), { encoding: 'utf8', timeout: 60_000 });
      const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
      const out = JSON.parse(line?.slice(7) ?? '{}') as Record<string, unknown>;
      expect(out).toMatchObject({ enabled: true, identityOk: true, testEvent: true, result: { status: 200, id: 'evt_rt', n: 7, upstream: 200 }, ping: { ok: true, environment: 'test' }, edge: 200, missing: ['MISSING_VAR'] });
      expect(out.warn).toBeUndefined();
      expect(stub.invalid).toEqual([]);
      const recs = stub.records.filter((x) => x.kind !== 'sdk_health');
      expect(kinds(recs).sort()).toEqual(['call', 'config', 'finish', 'finish', 'finish', 'finish', 'start', 'start', 'start', 'start', 'verified', 'verified']);
      expect(JSON.stringify(stub.records)).not.toMatch(/CANARY|secret|zzz-env-value/);
      const runtime = ofKind(stub.records, 'start')[0]?.sdk?.runtime;
      expect(runtime).toMatch(/^(node|deno|bun)$/);
    });
  }
});

describe('served by Deno.serve (how a Supabase Edge Function runs a handler)', () => {
  const deno = RUNTIMES.find((rt) => rt.name === 'deno');
  it.skipIf(deno?.bin === undefined && !REQUIRED)('webhook() receives the request, monitored or not', async () => {
    expect(deno?.bin, 'deno not installed (required in CI)').toBeDefined();
    const r = await run(deno?.bin as string, ['run', '--allow-net', '--allow-read', `${root}test/deno-serve.mjs`, pathToFileURL(`${dist}signal-sdk.mjs`).href, stub.url, KEY], { encoding: 'utf8', timeout: 60_000 });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    expect(JSON.parse(line?.slice(7) ?? '{}')).toEqual({ monitored: [200, 'raw-body'], passthrough: [200, 'raw-body'] });
  });
});

describe('edge-like runtime: ONLY web globals (any Node global access = ReferenceError = failure)', () => {
  function edgeSdk(fetchImpl: typeof fetch): { createMonitor: typeof import('../src').createMonitor; ctx: object } {
    // A bare vm context has ES builtins only: no process, Buffer, require, setImmediate, global, __dirname…
    const ctx = createContext({
      fetch: fetchImpl, URL, TextEncoder, AbortController, Headers, Request, Response, setTimeout, clearTimeout, console, performance,
      crypto: webcrypto,
    });
    const sdk = runInContext(`${readFileSync(`${dist}signal-sdk.iife.js`, 'utf8')};\nSignalSDK`, ctx) as { createMonitor: typeof import('../src').createMonitor };
    return { createMonitor: sdk.createMonitor, ctx };
  }

  it('globals really are absent in the harness', () => {
    const { ctx } = edgeSdk(fetch);
    for (const name of ['process', 'Buffer', 'require', 'setImmediate', 'global', 'module', '__dirname']) {
      expect(runInContext(`typeof ${name}`, ctx as never), name).toBe('undefined');
    }
  });

  it('full flow works; request body never read; Edge-style waitUntil used; cross-realm errors keep identity', async () => {
    stub.records.length = 0;
    const { createMonitor } = edgeSdk((...a) => fetch(...a));
    const held: Promise<unknown>[] = [];
    const m = createMonitor({ apiKey: KEY, ingestUrl: stub.url, waitUntil: (p) => void held.push(p) });
    expect(m.enabled).toBe(true);
    const req = new Request('https://app.example.com/webhook', { method: 'POST', body: '{"a":1}' });
    const h = m.webhook({ provider: 'stripe' }, async (ctx, r: Request) => {
      ctx.verify(() => stripeEvent());
      await ctx.step('s', () => 1);
      return new Response('ok', { status: 200, headers: { 'x-from': new URL(r.url).host } });
    });
    const res = await h(req);
    expect(res.status).toBe(200);
    expect(req.bodyUsed).toBe(false);
    await Promise.all(held);
    expect(kinds(stub.records)).toEqual(expect.arrayContaining(['start', 'verified', 'finish']));
    const err = new Error('cross-realm');
    await expect(m.webhook({ provider: 'github' }, () => { throw err; })()).rejects.toBe(err);
    expect((await m.ping()).ok).toBe(true);
    expect((await m.sendTestEvent()).ok).toBe(true);
  });

  it('source + bundle use no Node-only APIs (static check)', () => {
    const banned = /\b(?:process\.|Buffer\b|require\(|__dirname|__filename|setImmediate|from ['"]node:|import\(['"]node:)/;
    for (const f of ['src/monitor.ts', 'src/transport.ts', 'src/util.ts', 'src/types.ts', 'src/index.ts', '../shared/src/redact.ts', '../shared/src/sig-patterns.ts']) {
      const code = readFileSync(`${root}${f}`, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(banned.test(code), f).toBe(false);
    }
    expect(banned.test(readFileSync(`${dist}signal-sdk.mjs`, 'utf8').replace(/\/\/.*$/gm, ''))).toBe(false);
  });
});

describe('single-file build', () => {
  it('has no imports/exports of dependencies and fits the size budget (≤15 KB min+gzip)', async () => {
    const { gzipSync } = await import('node:zlib');
    for (const f of ['signal-sdk.mjs', 'signal-sdk.min.mjs']) {
      const code = readFileSync(`${dist}${f}`, 'utf8');
      expect(code, f).not.toMatch(/^\s*import\s/m);
      expect(code, f).not.toMatch(/\brequire\s*\(/);
    }
    const size = gzipSync(readFileSync(`${dist}signal-sdk.min.mjs`)).length;
    expect(size).toBeLessThanOrEqual(15 * 1024);
    expect(JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { dependencies: object }).toMatchObject({ dependencies: {} });
  });
});
