// P2.8: the Resend example Edge Function, run by Deno as a customer would deploy it. Real Svix signing and the real `resend`
// verifier, real supabase-js, the example's SQL in a real Postgres behind a small stand-in for Supabase's REST API, real Signal
// ingest. Not exercised: hosted Supabase (gateway, verify_jwt, RLS role mapping by the platform) and real Resend events.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, listen, setupEdgeProof, until, type DeliveryRow, type EdgeProof } from './edge-helpers';

const DENO = process.env.DENO_BIN;
const REQUIRED = process.env.CI !== undefined;
const run = promisify(execFile);
// Test values only, assembled so they never look like real keys in the repository.
const SIGNING_KEY = Buffer.from('resend-example-test-signing-key!');
const WEBHOOK_SECRET = `${['whsec', ''].join('_')}${SIGNING_KEY.toString('base64')}`;
const SECRET_KEY = ['sb', 'secret', 'test', 'y'.repeat(16)].join('_');
const ANON_KEY = ['sb', 'publishable', 'test', 'z'.repeat(16)].join('_');

let proof: EdgeProof;
let shop: TestDatabase; // the customer's database
let rest: Server;
let restUrl = '';
const children: ChildProcess[] = [];

/** Supabase's REST API, only what the example calls: `POST /rest/v1/rpc/apply_resend_event` under the key's database role. */
async function startRest(): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const send = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
        const role = req.headers.apikey === SECRET_KEY ? 'service_role' : req.headers.apikey === ANON_KEY ? 'anon' : undefined;
        if (role === undefined) { send(401, { code: 'PGRST301', message: 'bad key' }); return; }
        if (req.url?.split('?')[0] !== '/rest/v1/rpc/apply_resend_event') { send(404, { code: 'PGRST202', message: 'no such function' }); return; }
        const a = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>;
        const client = await shop.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          const r = await client.query<{ r: string }>('SELECT public.apply_resend_event($1, $2, $3, $4, $5) AS r', [a.p_event_id, a.p_event_type, a.p_event_at, a.p_email_id, a.p_status]);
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

const denoEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  DENO_DIR: join(proof.project, '..', 'deno-cache-resend'), DENO_NO_UPDATE_CHECK: '1',
  ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }), ...extra,
});
const entry = (): string => join(proof.fnDir('resend-webhook'), 'index.ts');
/** Versions AND integrity hashes are pinned: a changed or different package fails the run. */
const lock = (): string[] => [`--lock=${join(proof.project, 'deno.lock')}`, '--frozen'];

interface Fn { url: string; output: () => string }
async function serve(env: Record<string, string>): Promise<Fn> {
  const port = await freePort();
  let output = '';
  const child = spawn(DENO as string, ['run', ...lock(), '--allow-net', '--allow-env', '--allow-read', entry()], {
    cwd: proof.fnDir('resend-webhook'), stdio: ['ignore', 'pipe', 'pipe'],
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
  RESEND_API_KEY: ['re', 'test', 'unused'].join('_'), RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPABASE_URL: restUrl,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: key }),
});

interface Ev { id: string; type: string; emailId?: string; at?: Date; key?: Buffer }
/** Signed the way Svix signs: HMAC-SHA256 of "id.timestamp.body" with the decoded secret. */
async function send(fn: Fn, e: Ev): Promise<{ status: number; text: string }> {
  const body = JSON.stringify({
    type: e.type, created_at: (e.at ?? new Date()).toISOString(),
    data: { email_id: e.emailId ?? 'mail_1', to: ['canary@example.com'], subject: 'canary subject', from: 'shop@example.com' },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v1,${createHmac('sha256', e.key ?? SIGNING_KEY).update(`${e.id}.${timestamp}.${body}`).digest('base64')}`;
  const r = await fetch(fn.url, { method: 'POST', headers: { 'svix-id': e.id, 'svix-timestamp': timestamp, 'svix-signature': signature }, body });
  return { status: r.status, text: await r.text() };
}

type Row = DeliveryRow & { event_id: string | null; event_type: string | null; http_status_returned: number | null };
const rows = async (): Promise<Row[]> => proof.q<Row & Record<string, unknown>>(
  'SELECT provider, event_id, event_type, outcome, signature, sdk_runtime, steps, http_status_returned FROM deliveries ORDER BY first_received_at, id', []);
/** The next delivery recorded after `before` rows, once it is finished or rejected. */
const next = (before: number): Promise<Row> => until('a delivery', async () => {
  const all = await rows();
  const r = all[before];
  return r !== undefined && (r.outcome !== null || r.signature === 'invalid') ? r : undefined;
});
const status = async (emailId = 'mail_1'): Promise<string | undefined> =>
  (await shop.admin.query<{ status: string }>('SELECT status FROM public.email_status WHERE email_id = $1', [emailId])).rows[0]?.status;
const marked = async (id: string): Promise<boolean> => (await shop.admin.query('SELECT 1 FROM public.resend_events WHERE event_id = $1', [id])).rowCount === 1;

describe.skipIf(DENO === undefined && !REQUIRED)('example Resend webhook function under Deno', () => {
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
    const dir = join(proof.project, 'supabase/migrations');
    for (const f of readdirSync(dir).sort()) await shop.admin.query(readFileSync(join(dir, f), 'utf8'));
    rest = await startRest();
    restUrl = `http://127.0.0.1:${(rest.address() as { port: number }).port}`;
    await run(DENO as string, ['check', ...lock(), entry()], { cwd: proof.fnDir('resend-webhook'), env: denoEnv(), timeout: 180_000 });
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

  it('delivered: the status is stored and marked in one go; Signal sees a verified, processed delivery with the step', async () => {
    const before = (await rows()).length;
    expect(await send(fn, { id: 'msg_ok', type: 'email.delivered' }), fn.output()).toEqual({ status: 200, text: 'ok' });
    expect(await next(before)).toMatchObject({
      provider: 'resend', event_id: 'msg_ok', event_type: 'email.delivered', signature: 'valid', outcome: 'processed', sdk_runtime: 'deno',
      steps: [{ name: 'email_status_update', ok: true }],
    });
    expect([await status(), await marked('msg_ok')]).toEqual(['delivered', true]);
  });

  it('a retry of an applied event changes nothing and is reported as a skipped duplicate', async () => {
    const before = (await rows()).length;
    expect((await send(fn, { id: 'msg_ok', type: 'email.delivered' })).status).toBe(200);
    expect(await next(before)).toMatchObject({ outcome: 'skipped_duplicate', signature: 'valid' });
  });

  it('a failed write leaves NOTHING behind, answers 500, and the retry then applies it', async () => {
    await shop.admin.query(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'write refused'; END $$`);
    await shop.admin.query('CREATE TRIGGER boom BEFORE INSERT ON public.email_status FOR EACH ROW EXECUTE FUNCTION public.boom()');
    let before = (await rows()).length;
    try {
      expect((await send(fn, { id: 'msg_fail', type: 'email.bounced', emailId: 'mail_2' })).status).toBe(500);
      expect(await next(before)).toMatchObject({ outcome: 'failed', http_status_returned: 500, steps: [{ name: 'email_status_update', ok: false, code: 'db_error:p0001' }] });
      expect([await status('mail_2'), await marked('msg_fail')]).toEqual([undefined, false]);
    } finally {
      await shop.admin.query('DROP TRIGGER boom ON public.email_status');
      await shop.admin.query('DROP FUNCTION public.boom()');
    }
    before = (await rows()).length;
    expect((await send(fn, { id: 'msg_fail', type: 'email.bounced', emailId: 'mail_2' })).status).toBe(200);
    expect(await next(before)).toMatchObject({ outcome: 'processed' });
    expect([await status('mail_2'), await marked('msg_fail')]).toEqual(['bounced', true]);
  });

  it('the same event delivered twice at once is applied exactly once', async () => {
    const before = (await rows()).length;
    const both = await Promise.all([1, 2].map(() => send(fn, { id: 'msg_race', type: 'email.delivered', emailId: 'mail_3' })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await next(before + 1);
    await until('both finished', async () => ((await rows()).slice(before).every((r) => r.outcome !== null) ? true : undefined));
    expect((await rows()).slice(before).map((r) => r.outcome).sort()).toEqual(['processed', 'skipped_duplicate']);
    expect(await status('mail_3')).toBe('delivered');
  });

  it('delivery order: an older event never overwrites a newer status', async () => {
    const now = Date.now();
    expect((await send(fn, { id: 'msg_new', type: 'email.complained', emailId: 'mail_4', at: new Date(now) })).status).toBe(200);
    expect((await send(fn, { id: 'msg_old', type: 'email.delivered', emailId: 'mail_4', at: new Date(now - 600_000) })).status).toBe(200);
    expect(await status('mail_4')).toBe('complained');
    expect(await marked('msg_old')).toBe(true);
  });

  it('a forged signature: 400, nothing written, reported as rejected with no event identity', async () => {
    const before = (await rows()).length;
    const r = await send(fn, { id: 'msg_forged', type: 'email.delivered', emailId: 'mail_evil', key: Buffer.from('some-other-signing-key-entirely!') });
    expect(r).toEqual({ status: 400, text: 'bad signature' });
    expect(await next(before)).toMatchObject({ signature: 'invalid', outcome: null, event_id: null });
    expect([await status('mail_evil'), await marked('msg_forged')]).toEqual([undefined, false]);
  });

  it('an event type the example does not handle is acknowledged and writes nothing', async () => {
    expect(await send(fn, { id: 'msg_sent', type: 'email.sent' })).toEqual({ status: 200, text: 'ignored' });
    expect(await marked('msg_sent')).toBe(false);
  });

  it('the public (anon) key cannot write: database permission error, 500, nothing applied', async () => {
    const wrong = await serve(fullEnv(ANON_KEY));
    const before = (await rows()).length;
    expect((await send(wrong, { id: 'msg_anon', type: 'email.delivered', emailId: 'mail_5' })).status).toBe(500);
    expect(await next(before)).toMatchObject({ outcome: 'failed', steps: [{ name: 'email_status_update', ok: false, code: 'db_error:42501' }] });
    expect([await status('mail_5'), await marked('msg_anon')]).toEqual([undefined, false]);
  });

  it('a missing setting is reported by NAME when the function starts, and the request fails (so Resend retries)', async () => {
    const env = fullEnv();
    delete env.RESEND_WEBHOOK_SECRET;
    const broken = await serve(env);
    const missing = await until('config report', async () => {
      const r = await proof.q<{ name: string }>('SELECT name FROM config_reports WHERE NOT present', []);
      return r.length > 0 ? r : undefined;
    });
    expect(missing).toEqual([{ name: 'RESEND_WEBHOOK_SECRET' }]);
    expect((await send(broken, { id: 'msg_noenv', type: 'email.delivered' })).status).toBe(500);
  });

  it('no recipient, subject or setting value reached Signal', async () => {
    const stored = JSON.stringify([await rows(), await proof.q('SELECT * FROM config_reports', []), await proof.q('SELECT * FROM events', [])]);
    expect(stored).not.toMatch(/canary|shop@example|whsec|sb_secret|sb_publishable|re_test/);
  });
});
