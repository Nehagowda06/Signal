import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupEdgeProof, until, type EdgeProof } from './edge-helpers';

// P2.1 local smoke (`pnpm smoke:edge`): the same example functions in the REAL Supabase Edge runtime, served by
// `supabase functions serve` on Docker. Needs SUPABASE_BIN and Docker; skipped otherwise (not run in CI).
const SUPABASE = process.env.SUPABASE_BIN;
const FUNCTIONS = 'http://127.0.0.1:54321/functions/v1';
const RUNTIME_CONTAINER = 'supabase_edge_runtime_signal-example'; // project_id in the example's config.toml
const FORWARDER = 'signal-edge-forwarder';
const UNUSED = 'studio,gotrue,realtime,storage-api,imgproxy,mailpit,postgrest,postgres-meta,logflare,vector,supavisor';

const COLD_SAMPLES = 5;
const STRIPE_WEBHOOK_SECRET = ['whsec', 'test', 'x'.repeat(24)].join('_');
const MEASURED = ['baseline', 'proof-file', 'proof-npm'];

let proof: EdgeProof;
let serve: ChildProcess;
let output = '';

const quietEnv = { ...process.env, DO_NOT_TRACK: '1', SUPABASE_TELEMETRY_DISABLED: '1' };
const supabase = (args: string[]): void => { execFileSync(SUPABASE as string, args, { cwd: proof.project, env: quietEnv, stdio: 'pipe' }); };
const docker = (args: string[]): string => execFileSync('docker', args, { stdio: 'pipe' }).toString();

/** Every copy is a function nobody has called yet, so its first request boots a new worker. `baseline` has no SDK. */
function writeColdCopies(): void {
  mkdirSync(proof.fnDir('baseline'));
  writeFileSync(join(proof.fnDir('baseline'), 'index.ts'), "Deno.serve(() => Response.json({ ok: true }));\n");
  for (const fn of MEASURED) {
    for (let i = 0; i < COLD_SAMPLES; i += 1) {
      cpSync(proof.fnDir(fn), proof.fnDir(`cold-${fn}-${i}`), { recursive: true });
      appendFileSync(join(proof.project, 'supabase/config.toml'), `\n[functions.cold-${fn}-${i}]\nverify_jwt = false\n`);
    }
  }
}
const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

const invoke = async (fn: string): Promise<{ status: number; body: unknown; ms: number } | undefined> => {
  const start = performance.now();
  const res = await fetch(`${FUNCTIONS}/${fn}`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
  if (res === undefined || res.status === 502 || res.status === 503) return undefined;
  return { status: res.status, body: await res.json().catch(() => null), ms: Math.round(performance.now() - start) };
};

describe.skipIf(SUPABASE === undefined)('example Edge Functions in the Supabase Edge runtime', () => {
  beforeAll(async () => {
    proof = await setupEdgeProof();
    // The function's own .npmrc: how Supabase resolves a package from a non-default registry.
    writeFileSync(join(proof.fnDir('proof-npm'), '.npmrc'), `@signal-sdk:registry=http://host.docker.internal:${proof.registryPort}/\n`);
    // 127.0.0.1 inside the runtime container: the SDK allows plain http for localhost only. A forwarder sharing the
    // container's network carries it to the API on this machine.
    const envFile = join(proof.project, 'smoke.env');
    writeFileSync(envFile, `SIGNAL_API_KEY=${proof.key}\nSIGNAL_INGEST_URL=http://127.0.0.1:${proof.apiPort}\n`);
    // P2.8: the Stripe example's own settings (test values, assembled so they never look like real keys).
    appendFileSync(envFile, `STRIPE_SECRET_KEY=${['sk', 'test', 'unused'].join('_')}\nSTRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}\n`);
    writeColdCopies();
    supabase(['start', '-x', UNUSED]);
    serve = spawn(SUPABASE as string, ['functions', 'serve', '--env-file', envFile], { cwd: proof.project, env: quietEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    serve.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
    serve.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
    await until('functions serve', () => Promise.resolve(output.includes('Serving functions') ? true : undefined), 180_000);
    docker(['run', '-d', '--rm', '--name', FORWARDER, '--network', `container:${RUNTIME_CONTAINER}`, '--entrypoint', 'busybox',
      'postgres:16-alpine', 'nc', '-lk', '-p', String(proof.apiPort), '-e', 'nc', 'host.docker.internal', String(proof.apiPort)]);
  }, 600_000);

  afterAll(async () => {
    try {
      docker(['rm', '-f', FORWARDER]);
      if (serve.exitCode === null) {
        serve.kill();
        await once(serve, 'exit');
      }
      supabase(['stop', '--no-backup']);
    } finally {
      await proof.close();
    }
  }, 180_000);

  for (const fn of ['proof-npm', 'proof-file']) {
    it(`${fn}: runs in the Edge runtime and its deliveries reach ingest`, async () => {
      const before = (await proof.deliveries()).length;
      const first = await until(`${fn} to answer`, () => invoke(fn), 120_000);
      expect(first, output.slice(-3000)).toMatchObject({ status: 200, body: { ok: true, monitoring: true } });
      const warm: number[] = [];
      for (let i = 0; i < 9; i += 1) warm.push((await invoke(fn))?.ms ?? Number.NaN);
      process.stdout.write(`[edge] ${fn}: warm median ${median(warm)} ms\n`);

      const rows = await until(`${fn} deliveries`, async () => {
        const all = (await proof.deliveries()).slice(before);
        return all.length >= 10 && all.every((r) => r.outcome !== null) ? all : undefined;
      });
      process.stdout.write(`[edge] ${fn}: ${rows.length}/10 deliveries stored, sdk runtime '${rows[0]?.sdk_runtime ?? ''}'\n`);
      expect(rows).toHaveLength(10);
      for (const r of rows) expect(r).toMatchObject({ provider: 'custom:proof', outcome: 'processed', signature: 'not_checked' });
      expect(rows[0]?.steps).toMatchObject([{ name: 'proof_step', ok: true }]);
      if (fn === 'proof-npm') expect(proof.tarballHits()).toBeGreaterThan(0);
    }, 300_000);
  }

  // P2.8: the real runtime loads the pinned npm imports and verifies a Stripe signature. No database here (PostgREST is not
  // started), so only paths that write nothing: the database path is covered under plain Deno (edge-example-stripe.test.ts).
  it('stripe-webhook: boots, rejects a forged signature, acknowledges a verified event it does not handle', async () => {
    const stripe = new Stripe('unused'); // only its webhook helpers
    const call = async (secret: string): Promise<{ status: number; text: string } | undefined> => {
      const payload = JSON.stringify({ id: 'evt_edge_1', object: 'event', type: 'payment_intent.succeeded', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { object: 'payment_intent', id: 'pi_1' } } });
      const headers = { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) };
      const res = await fetch(`${FUNCTIONS}/stripe-webhook`, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
      if (res === undefined || res.status === 502 || res.status === 503) return undefined;
      return { status: res.status, text: await res.text() };
    };
    const before = (await proof.deliveries()).length;
    expect(await until('stripe-webhook to answer', () => call(STRIPE_WEBHOOK_SECRET), 120_000), output.slice(-3000)).toEqual({ status: 200, text: 'ignored' });
    expect(await call(['whsec', 'wrong', 'w'.repeat(24)].join('_'))).toEqual({ status: 400, text: 'bad signature' });
    const rows = await until('both deliveries', async () => {
      const all = (await proof.deliveries()).slice(before);
      return all.length >= 2 ? all : undefined;
    });
    expect(rows.map((r) => [r.provider, r.signature, r.outcome])).toEqual([['stripe', 'valid', 'processed'], ['stripe', 'invalid', null]]);
  }, 300_000);

  it('cold start: first request to a new worker, with and without the SDK', async () => {
    for (const fn of MEASURED) {
      const times: number[] = [];
      for (let i = 0; i < COLD_SAMPLES; i += 1) {
        const res = await invoke(`cold-${fn}-${i}`);
        expect(res?.status, output.slice(-3000)).toBe(200);
        times.push(res?.ms ?? Number.NaN);
      }
      process.stdout.write(`[edge] cold ${fn}: median ${median(times)} ms (${times.join(', ')})\n`);
    }
  }, 300_000);
});
