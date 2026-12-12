// P2.8: the Stripe example Edge Function, run by Deno as a customer would deploy it. Real Stripe signing and verification,
// real supabase-js, the example's SQL in a real Postgres behind a small stand-in for Supabase's REST API, real Signal ingest.
// Not exercised: hosted Supabase (gateway, verify_jwt, RLS role mapping by the platform) and real Stripe events.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, listen, setupEdgeProof, until, type DeliveryRow, type EdgeProof } from './edge-helpers';

const DENO = process.env.DENO_BIN;
const REQUIRED = process.env.CI !== undefined;
const run = promisify(execFile);
// Test values only, assembled so they never look like real keys in the repository.
const WEBHOOK_SECRET = ['whsec', 'test', 'x'.repeat(24)].join('_');
const SECRET_KEY = ['sb', 'secret', 'test', 'y'.repeat(16)].join('_');
const ANON_KEY = ['sb', 'publishable', 'test', 'z'.repeat(16)].join('_');
const stripe = new Stripe('unused'); // only its webhook helpers

let proof: EdgeProof;
let shop: TestDatabase; // the customer's database
let rest: Server;
let restUrl = '';
const children: ChildProcess[] = [];

/** Supabase's REST API, only what the example calls: `POST /rest/v1/rpc/apply_stripe_event` under the key's database role. */
async function startRest(): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const send = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
        const role = req.headers.apikey === SECRET_KEY ? 'service_role' : req.headers.apikey === ANON_KEY ? 'anon' : undefined;
        if (role === undefined) { send(401, { code: 'PGRST301', message: 'bad key' }); return; }
        if (req.url?.split('?')[0] !== '/rest/v1/rpc/apply_stripe_event') { send(404, { code: 'PGRST202', message: 'no such function' }); return; }
        const a = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>;
        const client = await shop.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          const r = await client.query<{ r: string }>('SELECT public.apply_stripe_event($1, $2, $3, $4, $5) AS r', [a.p_event_id, a.p_event_type, a.p_event_at, a.p_customer, a.p_status]);
          await client.query('COMMIT');
          send(200, r.rows[0]?.r);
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

const projectDir = (): string => proof.project;
const denoEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  DENO_DIR: join(projectDir(), '..', 'deno-cache-stripe'), DENO_NO_UPDATE_CHECK: '1',
  ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }), ...extra,
});
const entry = (): string => join(proof.fnDir('stripe-webhook'), 'index.ts');
/** Versions AND integrity hashes are pinned: a changed or different package fails the run. */
const lock = (): string[] => [`--lock=${join(projectDir(), 'deno.lock')}`, '--frozen'];

interface Fn { url: string; output: () => string }
async function serve(env: Record<string, string>): Promise<Fn> {
  const port = await freePort();
  let output = '';
  const child = spawn(DENO as string, ['run', ...lock(), '--allow-net', '--allow-env', '--allow-read', entry()], {
    cwd: proof.fnDir('stripe-webhook'), stdio: ['ignore', 'pipe', 'pipe'],
    env: denoEnv({ DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SIGNAL_API_KEY: proof.key, SIGNAL_INGEST_URL: proof.apiUrl, ...env }),
  });
  child.stdout.on('data', (d: Buffer) => { output += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { output += d.toString(); });
  children.push(child);
  const url = `http://127.0.0.1:${port}/`;
  await until('the function to listen', () => fetch(url, { method: 'GET' }).then(() => true).catch(() => undefined), 90_000);
  return { url, output: () => output };
}
const fullEnv = (key = SECRET_KEY): Record<string, string> => ({
  STRIPE_SECRET_KEY: ['sk', 'test', 'unused'].join('_'), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPABASE_URL: restUrl,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: key }),
});

interface Ev { id: string; type: string; created?: number; customer?: string | null; status?: string; secret?: string }
async function send(fn: Fn, e: Ev): Promise<{ status: number; text: string }> {
  const payload = JSON.stringify({
    id: e.id, object: 'event', type: e.type, livemode: false, created: e.created ?? Math.floor(Date.now() / 1000), api_version: '2025-03-31.basil',
    data: { object: { object: 'thing', id: `obj_${e.id}`, customer: e.customer === undefined ? 'cus_1' : e.customer, ...(e.status ? { status: e.status } : {}), customer_email: 'canary@example.com' } },
  });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: e.secret ?? WEBHOOK_SECRET });
  const r = await fetch(fn.url, { method: 'POST', headers: { 'stripe-signature': header }, body: payload });
  return { status: r.status, text: await r.text() };
}

type Row = DeliveryRow & { event_id: string | null; reject_reason: string | null; error_code: string | null; http_status_returned: number | null };
const rows = async (): Promise<Row[]> => proof.q<Row & Record<string, unknown>>(
  'SELECT provider, event_id, outcome, signature, sdk_runtime, steps, reject_reason, error_code, http_status_returned FROM deliveries ORDER BY first_received_at, id', []);
/** The next delivery recorded after `before` rows, once it is finished or rejected. */
const next = (before: number): Promise<Row> => until('a delivery', async () => {
  const all = await rows();
  const r = all[before];
  return r !== undefined && (r.outcome !== null || r.signature === 'invalid') ? r : undefined;
});
const state = async (customer = 'cus_1'): Promise<string | undefined> =>
  (await shop.admin.query<{ status: string }>('SELECT status FROM public.subscriptions WHERE stripe_customer_id = $1', [customer])).rows[0]?.status;
const marked = async (id: string): Promise<boolean> => (await shop.admin.query('SELECT 1 FROM public.stripe_events WHERE event_id = $1', [id])).rowCount === 1;

describe.skipIf(DENO === undefined && !REQUIRED)('example Stripe webhook function under Deno', () => {
  let fn: Fn;
  beforeAll(async () => {
    expect(DENO !== undefined && existsSync(DENO), 'DENO_BIN must point at Deno (required in CI)').toBe(true);
    proof = await setupEdgeProof();
    shop = await createTestDatabase({ migrate: false });
    // Supabase's roles (cluster-wide; other suites create them too). service_role bypasses RLS there, so it does here.
    for (const r of ['anon', 'authenticated', 'service_role']) {
      await shop.admin.query(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
    }
    await shop.admin.query('ALTER ROLE service_role BYPASSRLS');
    await shop.admin.query('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role');
    const dir = join(projectDir(), 'supabase/migrations');
    for (const f of readdirSync(dir).sort()) await shop.admin.query(readFileSync(join(dir, f), 'utf8'));
    rest = await startRest();
    restUrl = `http://127.0.0.1:${(rest.address() as { port: number }).port}`;
    await run(DENO as string, ['check', ...lock(), entry()], { cwd: proof.fnDir('stripe-webhook'), env: denoEnv(), timeout: 180_000 });
    fn = await serve(fullEnv());
  }, 300_000);

  afterAll(async () => {
    for (const c of children) {
      if (c.exitCode === null) {
        c.kill();
        await once(c, 'exit');
      }
    }
    rest.close();
    await shop.drop();
    await proof.close();
  });

  it('success: signed event → state changed and marked in one go; Signal sees a verified, processed delivery with the starter step', async () => {
    const before = (await rows()).length;
    expect(await send(fn, { id: 'evt_ok', type: 'checkout.session.completed' }), fn.output()).toEqual({ status: 200, text: 'ok' });
    expect(await next(before)).toMatchObject({ provider: 'stripe', event_id: 'evt_ok', signature: 'valid', outcome: 'processed', sdk_runtime: 'deno', steps: [{ name: 'apply_payment', ok: true }] });
    expect([await state(), await marked('evt_ok')]).toEqual(['active', true]);
  });

  it('redelivery of an applied event changes nothing and is reported as a skipped duplicate', async () => {
    const before = (await rows()).length;
    expect((await send(fn, { id: 'evt_ok', type: 'checkout.session.completed' })).status).toBe(200);
    expect(await next(before)).toMatchObject({ outcome: 'skipped_duplicate', signature: 'valid' });
  });

  it('a failed write leaves NOTHING behind (no marker), answers 500, and the retry then applies it', async () => {
    await shop.admin.query(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'write refused'; END $$`);
    await shop.admin.query('CREATE TRIGGER boom BEFORE INSERT ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.boom()');
    let before = (await rows()).length;
    try {
      expect((await send(fn, { id: 'evt_fail', type: 'invoice.payment_failed', customer: 'cus_2' })).status).toBe(500);
      expect(await next(before)).toMatchObject({ outcome: 'failed', http_status_returned: 500, steps: [{ name: 'flag_payment_failed', ok: false, code: 'db_error:p0001' }] });
      expect([await state('cus_2'), await marked('evt_fail')]).toEqual([undefined, false]);
    } finally {
      await shop.admin.query('DROP TRIGGER boom ON public.subscriptions');
      await shop.admin.query('DROP FUNCTION public.boom()');
    }
    before = (await rows()).length;
    expect((await send(fn, { id: 'evt_fail', type: 'invoice.payment_failed', customer: 'cus_2' })).status).toBe(200);
    expect(await next(before)).toMatchObject({ outcome: 'processed' });
    expect([await state('cus_2'), await marked('evt_fail')]).toEqual(['past_due', true]);
  });

  it('the same event delivered twice at once is applied exactly once', async () => {
    const before = (await rows()).length;
    const both = await Promise.all([1, 2].map(() => send(fn, { id: 'evt_race', type: 'invoice.paid', customer: 'cus_3' })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await next(before + 1);
    await until('both finished', async () => ((await rows()).slice(before).every((r) => r.outcome !== null) ? true : undefined));
    expect((await rows()).slice(before).map((r) => r.outcome).sort()).toEqual(['processed', 'skipped_duplicate']);
    expect(await state('cus_3')).toBe('active');
  });

  it('delivery order: an older event never overwrites a newer state', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await send(fn, { id: 'evt_new', type: 'customer.subscription.deleted', customer: 'cus_4', created: now })).status).toBe(200);
    expect((await send(fn, { id: 'evt_old', type: 'customer.subscription.updated', customer: 'cus_4', created: now - 600, status: 'active' })).status).toBe(200);
    expect(await state('cus_4')).toBe('canceled');
    expect(await marked('evt_old')).toBe(true);
  });

  it('a forged signature: 400, nothing written, reported as rejected (not as a failed handler)', async () => {
    const before = (await rows()).length;
    const r = await send(fn, { id: 'evt_forged', type: 'checkout.session.completed', customer: 'cus_evil', secret: ['whsec', 'wrong', 'w'.repeat(24)].join('_') });
    expect(r).toEqual({ status: 400, text: 'bad signature' });
    expect(await next(before)).toMatchObject({ signature: 'invalid', outcome: null, event_id: null });
    expect([await state('cus_evil'), await marked('evt_forged')]).toEqual([undefined, false]);
  });

  it('an event type the example does not handle is acknowledged and writes nothing', async () => {
    expect(await send(fn, { id: 'evt_other', type: 'payment_intent.succeeded' })).toEqual({ status: 200, text: 'ignored' });
    expect(await marked('evt_other')).toBe(false);
  });

  it('the public (anon) key cannot write: database permission error, 500, nothing applied', async () => {
    const wrong = await serve(fullEnv(ANON_KEY));
    const before = (await rows()).length;
    expect((await send(wrong, { id: 'evt_anon', type: 'checkout.session.completed', customer: 'cus_5' })).status).toBe(500);
    expect(await next(before)).toMatchObject({ outcome: 'failed', steps: [{ name: 'apply_payment', ok: false, code: 'db_error:42501' }] });
    expect([await state('cus_5'), await marked('evt_anon')]).toEqual([undefined, false]);
  });

  it('a missing setting is reported by NAME when the function starts, and the request fails (so Stripe retries)', async () => {
    const env = fullEnv();
    delete env.STRIPE_WEBHOOK_SECRET;
    const broken = await serve(env);
    const missing = await until('config report', async () => {
      const r = await proof.q<{ name: string }>('SELECT name FROM config_reports WHERE NOT present', []);
      return r.length > 0 ? r : undefined;
    });
    expect(missing).toEqual([{ name: 'STRIPE_WEBHOOK_SECRET' }]);
    expect((await send(broken, { id: 'evt_noenv', type: 'checkout.session.completed' })).status).toBe(500);
  });

  it('nothing from the payload or the settings reached Signal', async () => {
    const stored = JSON.stringify([await rows(), await proof.q('SELECT * FROM config_reports', [])]);
    expect(stored).not.toMatch(/canary|cus_1|whsec|sb_secret|sb_publishable|sk_test/);
  });
});
