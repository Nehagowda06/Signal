// P2 EXIT run (`pnpm demo:p2`): a fake shop on Supabase + Stripe breaks in every way the phase lists, and each break must
// become the right incident with a plain-English hint and a copy-fix-prompt. Real: both functions under Deno as a customer
// deploys them, the packed SDK, Stripe signing, supabase-js, Postgres with row-level security, Signal ingest, detectors,
// sweeper and dashboard API. Stand-ins: Supabase's REST API and Stripe itself. Not exercised: hosted Supabase.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger } from '@signal/shared';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configHandler, detectHandler } from '../../worker/src/handlers';
import { createRunner } from '../../worker/src/runner';
import { sweepIncomplete } from '../../worker/src/sweeper';
import { freePort, listen, setupEdgeProof, until, type EdgeProof } from './edge-helpers';

const DENO = process.env.DENO_BIN;
const REQUIRED = process.env.CI !== undefined;
const run = promisify(execFile);
// Test values only, assembled so they never look like real keys in the repository.
const WEBHOOK_SECRET = ['whsec', 'test', 'x'.repeat(24)].join('_');
const SECRET_KEY = ['sb', 'secret', 'test', 'y'.repeat(16)].join('_');
const ANON_KEY = ['sb', 'publishable', 'test', 'z'.repeat(16)].join('_');
const stripe = new Stripe('unused'); // only its webhook helpers
const clock = { now: (): Date => new Date() };
const SETTINGS = { slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000 };
const say = (line: string): void => { process.stdout.write(`[demo:p2] ${line}\n`); };

let proof: EdgeProof;
let shop: TestDatabase; // the customer's database
let rest: Server;
let restUrl = '';
let runner: ReturnType<typeof createRunner> | undefined;
const children: ChildProcess[] = [];
const hung: ServerResponse[] = [];

/** Supabase's REST API, only what the two functions call, under the database role of the key they send. */
async function startRest(): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const send = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
        const role = req.headers.apikey === SECRET_KEY ? 'service_role' : req.headers.apikey === ANON_KEY ? 'anon' : undefined;
        if (role === undefined) { send(401, { code: 'PGRST301', message: 'bad key' }); return; }
        const url = new URL(req.url ?? '/', 'http://rest');
        const a = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>;
        if (a.p_customer === 'cus_hang') { hung.push(res); return; } // a database that never answers
        const client = await shop.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          let body: unknown;
          if (url.pathname === '/rest/v1/rpc/apply_stripe_event') {
            const r = await client.query<{ r: string }>('SELECT public.apply_stripe_event($1, $2, $3, $4, $5) AS r', [a.p_event_id, a.p_event_type, a.p_event_at, a.p_customer, a.p_status]);
            body = r.rows[0]?.r;
          } else if (url.pathname === '/rest/v1/orders' && req.method === 'PATCH') {
            const customer = (url.searchParams.get('stripe_customer_id') ?? '').replace(/^eq\./, '');
            body = (await client.query('UPDATE public.orders SET paid = true WHERE stripe_customer_id = $1 RETURNING *', [customer])).rows;
          } else {
            await client.query('ROLLBACK');
            send(404, { code: 'PGRST202', message: 'not found' });
            return;
          }
          await client.query('COMMIT');
          send(200, body);
        } catch (err) {
          await client.query('ROLLBACK');
          const code = (err as { code?: string }).code ?? 'XX000';
          send(code === '42501' ? 403 : 400, { code, message: (err as Error).message });
        } finally {
          client.release();
        }
      })();
    });
  });
  await listen(server);
  return server;
}

const denoEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  DENO_DIR: join(proof.project, '..', 'deno-cache-exit'), DENO_NO_UPDATE_CHECK: '1',
  ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }), ...extra,
});
const lock = (): string[] => [`--lock=${join(proof.project, 'deno.lock')}`, '--frozen'];
const entry = (name: string): string => join(proof.fnDir(name), 'index.ts');

interface Fn { url: string; child: ChildProcess }
async function serve(name: 'stripe-webhook' | 'fake-shop', env: Record<string, string>): Promise<Fn> {
  const port = await freePort();
  const child = spawn(DENO as string, ['run', ...lock(), '--allow-net', '--allow-env', '--allow-read', entry(name)], {
    cwd: proof.fnDir(name), stdio: 'ignore',
    env: denoEnv({ DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SIGNAL_API_KEY: proof.key, SIGNAL_INGEST_URL: proof.apiUrl, ...env }),
  });
  children.push(child);
  const url = `http://127.0.0.1:${port}/`;
  await until(`${name} to listen`, () => fetch(url).then(() => true).catch(() => undefined), 90_000);
  return { url, child };
}
const stripeEnv = (): Record<string, string> => ({ STRIPE_SECRET_KEY: ['sk', 'test', 'unused'].join('_'), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPABASE_URL: restUrl });
const goodEnv = (): Record<string, string> => ({ ...stripeEnv(), SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET_KEY }) });

async function send(fn: Fn, e: { id: string; type: string; customer: string; secret?: string }): Promise<number> {
  const payload = JSON.stringify({
    id: e.id, object: 'event', type: e.type, livemode: false, created: Math.floor(Date.now() / 1000), api_version: '2025-03-31.basil',
    data: { object: { object: 'thing', id: `obj_${e.id}`, customer: e.customer, customer_email: 'canary@example.com' } },
  });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: e.secret ?? WEBHOOK_SECRET });
  const r = await fetch(fn.url, { method: 'POST', headers: { 'stripe-signature': header }, body: payload });
  await r.text();
  return r.status;
}

interface Incident { id: string; kind: string; subjectKey: string; basis: string; status: string }
interface Guide { code: string; title: string; observed: string; causes: string[]; steps: string[] }
const incidents = async (): Promise<Incident[]> => (await proof.ingest.dashboard<{ items: Incident[] }>('GET', '/environments/test/incidents')).items;
const count = async (table: 'deliveries' | 'jobs', where: string): Promise<number> =>
  Number((await proof.q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, []))[0]?.n);

/** The one incident of `kind`: its hint and its Lovable prompt, checked for substance and for leaked payload data. */
async function explained(kind: string, code: string): Promise<Incident> {
  const found = await until(`a ${kind} incident`, async () => (await incidents()).find((i) => i.kind === kind));
  const detail = await proof.ingest.dashboard<{ guide: Guide }>('GET', `/incidents/${found.id}`);
  const { prompt } = await proof.ingest.dashboard<{ prompt: string }>('GET', `/incidents/${found.id}/fix-prompt?builder=lovable`);
  expect(detail.guide.code).toBe(code);
  expect([detail.guide.observed.length > 0, detail.guide.causes.length > 0, detail.guide.steps.length > 0]).toEqual([true, true, true]);
  expect(prompt).toContain(code);
  expect(prompt).not.toMatch(/canary|cus_|whsec|sb_secret|sb_publishable|sk_test/);
  say(`${kind} → ${code}: ${detail.guide.title} (prompt ${prompt.length} characters)`);
  return found;
}

describe.skipIf(DENO === undefined && !REQUIRED)('P2 exit: a fake shop breaks and Signal explains each break', () => {
  let good: Fn;

  beforeAll(async () => {
    expect(DENO !== undefined && existsSync(DENO), 'DENO_BIN must point at Deno (required in CI)').toBe(true);
    proof = await setupEdgeProof();
    cpSync(join(import.meta.dirname, 'fixtures/fake-shop'), proof.fnDir('fake-shop'), { recursive: true });
    cpSync(join(proof.fnDir('stripe-webhook'), 'signal-sdk.mjs'), join(proof.fnDir('fake-shop'), 'signal-sdk.mjs'));
    shop = await createTestDatabase({ migrate: false });
    // Supabase's roles (cluster-wide; other suites create them too). service_role bypasses RLS there, so it does here.
    for (const r of ['anon', 'authenticated', 'service_role']) {
      await shop.admin.query(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
    }
    await shop.admin.query('ALTER ROLE service_role BYPASSRLS');
    await shop.admin.query('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role');
    const dir = join(proof.project, 'supabase/migrations');
    for (const f of readdirSync(dir).sort()) await shop.admin.query(readFileSync(join(dir, f), 'utf8'));
    // The fake shop's table: row-level security on, no policy. The public key sees no row; Supabase reports no error.
    await shop.admin.query(`CREATE TABLE public.orders (stripe_customer_id text PRIMARY KEY, paid boolean NOT NULL DEFAULT false);
      ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, UPDATE ON public.orders TO anon, service_role;
      INSERT INTO public.orders (stripe_customer_id) VALUES ('cus_paid'), ('cus_twice')`);
    rest = await startRest();
    restUrl = `http://127.0.0.1:${(rest.address() as { port: number }).port}`;
    for (const name of ['stripe-webhook', 'fake-shop'] as const) {
      await run(DENO as string, ['check', ...lock(), entry(name)], { cwd: proof.fnDir(name), env: denoEnv(), timeout: 180_000 });
    }
    const pool = proof.ingest.db.poolAs('worker_core');
    runner = createRunner({
      pool, clock, logger: createLogger({ level: 'silent', name: 'test' }), workerId: 'exit', leaseMs: 60_000, pollIntervalMs: 50,
      shutdownTimeoutMs: 1000, backoff: { baseMs: 10, capMs: 100 },
      queues: {
        detect: { handler: detectHandler(pool, () => ({ now: clock.now(), ...SETTINGS })), concurrency: 2 },
        config: { handler: configHandler(pool, { clock, logger: createLogger({ level: 'silent', name: 'test' }) }), concurrency: 1 },
      },
    });
    runner.start();
    good = await serve('stripe-webhook', goodEnv());
  }, 300_000);

  afterAll(async () => {
    for (const c of children) {
      if (c.exitCode === null && c.signalCode === null) {
        c.kill();
        await once(c, 'exit');
      }
    }
    for (const res of hung) res.destroy();
    await runner?.stop(); // unset when setup failed early
    rest.closeAllConnections();
    rest.close();
    await shop.drop();
    await proof.close();
  });

  const settled = (): Promise<unknown> => until('detection to finish', async () =>
    ((await count('jobs', "queue IN ('detect', 'config') AND status <> 'done'")) === 0 ? true : undefined));

  it('success, and the same event sent again: applied once, no incident', async () => {
    for (let i = 0; i < 2; i++) expect(await send(good, { id: 'evt_ok', type: 'checkout.session.completed', customer: 'cus_ok' })).toBe(200);
    await until('both recorded', async () => ((await count('deliveries', 'outcome IS NOT NULL')) === 2 ? true : undefined));
    await settled();
    expect(await incidents()).toEqual([]);
    say('success and redelivery: no incident');
  });

  it('a failed database write', async () => {
    await shop.admin.query(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'write refused'; END $$`);
    await shop.admin.query('CREATE TRIGGER boom BEFORE INSERT ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.boom()');
    try {
      expect(await send(good, { id: 'evt_fail', type: 'invoice.payment_failed', customer: 'cus_fail' })).toBe(500);
      await explained('failed', 'PROC_DB_ERROR');
    } finally {
      await shop.admin.query('DROP TRIGGER boom ON public.subscriptions');
      await shop.admin.query('DROP FUNCTION public.boom()');
    }
  });

  it('a write that row-level security silently turns into nothing, answered 200', async () => {
    const naive = await serve('fake-shop', { ...stripeEnv(), SUPABASE_KEY: ANON_KEY });
    expect(await send(naive, { id: 'evt_rls', type: 'invoice.paid', customer: 'cus_paid' })).toBe(200);
    await explained('payment_not_applied', 'PROC_DB_ZERO_ROWS');
    expect((await shop.admin.query("SELECT paid FROM public.orders WHERE stripe_customer_id = 'cus_paid'")).rows).toEqual([{ paid: false }]);
  });

  it('the same event applied twice by a handler that does not remember events', async () => {
    const naive = await serve('fake-shop', { ...stripeEnv(), SUPABASE_KEY: SECRET_KEY });
    for (let i = 0; i < 2; i++) expect(await send(naive, { id: 'evt_twice', type: 'customer.subscription.updated', customer: 'cus_twice' })).toBe(200);
    await explained('double_processed', 'DUP_DOUBLE_PROCESSED');
  });

  it('a signature that does not verify', async () => {
    expect(await send(good, { id: 'evt_forged', type: 'checkout.session.completed', customer: 'cus_evil', secret: ['whsec', 'wrong', 'w'.repeat(24)].join('_') })).toBe(400);
    await explained('signature_invalid', 'SIG_INVALID');
  });

  it('a missing setting', async () => {
    const env = goodEnv();
    delete env.STRIPE_WEBHOOK_SECRET;
    await serve('stripe-webhook', env);
    const found = await explained('env_var_missing', 'ENV_VAR_MISSING');
    expect(found.subjectKey).toContain('STRIPE_WEBHOOK_SECRET');
  });

  it('a function killed while it runs: flagged after the deadline, labelled a hypothesis', async () => {
    const doomed = await serve('stripe-webhook', goodEnv());
    const sent = send(doomed, { id: 'evt_hang', type: 'charge.refunded', customer: 'cus_hang' }).catch(() => 0);
    // The SDK announces a handler that outlives its early-start delay, so the start is on record before the process dies.
    await until('the unfinished delivery', async () => ((await count('deliveries', "outcome IS NULL AND signature <> 'invalid'")) === 1 ? true : undefined));
    doomed.child.kill('SIGKILL');
    await once(doomed.child, 'exit');
    await sent;
    const later = new Date(Date.now() + 3_600_000);
    await sweepIncomplete(proof.ingest.db.poolAs('worker_core'), { ctx: { now: later, ...SETTINGS }, batch: 100, maxBatches: 2, maxAgeMs: 7 * 86_400_000 });
    expect(await explained('incomplete', 'PROC_INCOMPLETE')).toMatchObject({ basis: 'hypothesis' });
  });

  it('nothing else was raised, and the setup checks show what is wrong', async () => {
    await settled();
    expect((await incidents()).map((i) => i.kind).sort()).toEqual(
      ['double_processed', 'env_var_missing', 'failed', 'incomplete', 'payment_not_applied', 'signature_invalid']);
    // A later start had every setting again, so that one incident closed itself; the rest wait for the user.
    expect((await incidents()).filter((i) => i.status === 'resolved').map((i) => i.kind)).toEqual(['env_var_missing']);
    const { checks } = await proof.ingest.dashboard<{ checks: { id: string; status: string }[] }>('POST', '/environments/test/readiness');
    const failing = checks.filter((c) => c.status === 'fail').map((c) => c.id).sort();
    expect(failing).toEqual(expect.arrayContaining(['applied_once', 'no_incomplete', 'writes_allowed']));
    say(`setup checks failing: ${failing.join(', ')}`);
  });
});
