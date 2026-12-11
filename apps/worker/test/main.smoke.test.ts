import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { ingest, rec, uuid, verifiedRun, type Env } from './helpers';
import { addRecipient } from './alert-helpers';
import { header, startFakeSmtp } from './fake-smtp';

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});

// Child gets ONLY an explicit env (no inherited secrets). PATH is a fixed system path + the node dir.
const SAFE_PATH = `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`;
// node + tsx loader, one process: .bin/tsx is a shell shim that Windows cannot spawn.
const NODE_ARGS = ['--import', 'tsx'];
// Windows has no SIGTERM (kill() terminates the process), so a graceful exit 0 is only provable on POSIX.
const STOPPED = process.platform === 'win32' ? null : 0;
const MAIN = resolve(import.meta.dirname, '../src/main.ts');

function spawnWorker(extraEnv: Record<string, string>): { out: () => string; exit: Promise<number | null>; kill: (s: NodeJS.Signals) => void } {
  const child = spawn(process.execPath, [...NODE_ARGS, MAIN], { env: { PATH: SAFE_PATH, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { out += d.toString(); });
  return { out: () => out, exit: once(child, 'exit').then(([code]) => code as number | null), kill: (s) => child.kill(s) };
}

describe('worker process (real binary)', () => {
  it('boots from env, processes a detect job + sweeps incomplete, exits 0 on SIGTERM, logs no credentials', async () => {
    const t = await createTestTenant(env.api);
    const dbUrl = new URL(env.db.url);
    dbUrl.searchParams.set('options', '-c role=worker_core');
    const now = new Date();
    await ingest(env, t, verifiedRun(uuid(), 'evt_smoke', 'failed'), now);
    await ingest(env, t, [rec.start(uuid())], new Date(now.getTime() - 3_600_000)); // stuck for 1 h

    const w = spawnWorker({
      APP_ENV: 'test', WORKER_DATABASE_URL: dbUrl.toString(), LOG_LEVEL: 'info', WORKER_POLL_INTERVAL_MS: '50',
      SWEEP_INTERVAL_MS: '200', SHUTDOWN_TIMEOUT_MS: '3000',
    });
    try {
      const deadline = Date.now() + 20_000;
      let kinds: string[] = [];
      while (Date.now() < deadline) {
        kinds = (await env.q<{ kind: string }>('SELECT kind FROM incidents WHERE environment_id = $1', [t.environmentId])).map((r) => r.kind).sort();
        if (kinds.length === 2) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(kinds).toEqual(['failed', 'incomplete']);
      expect((await env.q<{ status: string }>("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'detect' ORDER BY status", [t.projectId])).map((r) => r.status)).toContain('done');
    } finally {
      w.kill('SIGTERM');
    }
    expect(await w.exit).toBe(STOPPED);
    expect(w.out()).toContain('worker started');
    expect(w.out()).toContain('email not configured'); // planning runs, mails wait queued
    const password = new URL(env.db.url).password;
    if (password !== '') expect(w.out()).not.toContain(password); // db password never logged
    expect(w.out()).not.toContain(env.db.url);
  }, 60_000);

  // signup → project → key → ingest → detect → incident → alert plan → email (real worker binary, fake provider over HTTP)
  it('end to end (EMAIL_PROVIDER=resend): failing live delivery → incident → one alert email to the verified recipient via the provider API', async () => {
    const t = await createTestTenant(env.api, 'live');
    const r = await addRecipient(env, t);
    await addRecipient(env, t, { status: 'pending' }); // must never receive the alert
    const got: { headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => { raw += c.toString(); });
      req.on('end', () => {
        got.push({ headers: req.headers, body: JSON.parse(raw) as Record<string, unknown> });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'provider-msg-1' }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as { port: number }).port;
    const dbUrl = new URL(env.db.url);
    dbUrl.searchParams.set('options', '-c role=worker_core');
    const KEY = ['re', 'E2ECANARYKEY1234567890'].join('_');
    const SECRET = 'e2e-alert-secret-0123456789-abcdefghij';
    const d = uuid();
    await ingest(env, t, [rec.start(d), rec.verified(d, 'evt_e2e', { livemode: true }), rec.finish(d, 'failed', { signature: 'valid' })]);
    const w = spawnWorker({
      APP_ENV: 'test', WORKER_DATABASE_URL: dbUrl.toString(), LOG_LEVEL: 'info', WORKER_POLL_INTERVAL_MS: '50', SWEEP_INTERVAL_MS: '60000', SHUTDOWN_TIMEOUT_MS: '3000',
      ALERT_TOKEN_SECRET: SECRET, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: KEY, EMAIL_FROM: 'alerts@example.test', PUBLIC_API_URL: 'http://localhost:3001', DASHBOARD_URL: 'http://localhost:5173',
      RESEND_API_URL: `http://127.0.0.1:${port}`,
    });
    try {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline && got.length === 0) await new Promise((x) => setTimeout(x, 100));
      await new Promise((x) => setTimeout(x, 500)); // would a duplicate show up?
      expect(got).toHaveLength(1);
      const [m] = got;
      expect(m?.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(m?.body).toMatchObject({ from: 'Signal Alerts <alerts@example.test>', to: [r.email], subject: '[Signal] LIVE alert: Webhook handler failed' });
      const ob = await env.q<{ id: string; status: string; provider_message_id: string | null }>('SELECT id, status, provider_message_id FROM email_outbox WHERE project_id = $1', [t.projectId]);
      expect(ob).toMatchObject([{ status: 'sent', provider_message_id: 'provider-msg-1' }]);
      expect(m?.headers['idempotency-key']).toBe(ob[0]?.id);
    } finally {
      w.kill('SIGTERM');
      server.close();
    }
    expect(await w.exit).toBe(STOPPED);
    for (const secret of [KEY, SECRET, r.email]) expect(w.out()).not.toContain(secret);
  }, 60_000);

  // Same flow over SMTP (default provider; MVP = Gmail). Fake SMTP server on localhost, SMTP_TLS=none (refused outside dev/test).
  it('end to end (SMTP, default provider): failing live delivery → incident → one alert email, authenticated, no secrets in logs', async () => {
    const t = await createTestTenant(env.api, 'live');
    const r = await addRecipient(env, t);
    await addRecipient(env, t, { status: 'pending' }); // must never receive the alert
    const smtp = await startFakeSmtp();
    const dbUrl = new URL(env.db.url);
    dbUrl.searchParams.set('options', '-c role=worker_core');
    const PASS = ['app', 'E2ECANARYPASS1234'].join('-');
    const SECRET = 'e2e-alert-secret-0123456789-abcdefghij';
    const USER = 'e2e.sender@example.test';
    const d = uuid();
    await ingest(env, t, [rec.start(d), rec.verified(d, 'evt_e2e_smtp', { livemode: true }), rec.finish(d, 'failed', { signature: 'valid' })]);
    const w = spawnWorker({
      APP_ENV: 'test', WORKER_DATABASE_URL: dbUrl.toString(), LOG_LEVEL: 'info', WORKER_POLL_INTERVAL_MS: '50', SWEEP_INTERVAL_MS: '60000', SHUTDOWN_TIMEOUT_MS: '3000',
      ALERT_TOKEN_SECRET: SECRET, EMAIL_FROM: 'alerts@example.test', PUBLIC_API_URL: 'http://localhost:3001', DASHBOARD_URL: 'http://localhost:5173',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_USER: USER, SMTP_PASS: PASS, SMTP_TLS: 'none',
    });
    try {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline && smtp.got.data.length === 0) await new Promise((x) => setTimeout(x, 100));
      await new Promise((x) => setTimeout(x, 500)); // would a duplicate show up?
      expect(smtp.got.data).toHaveLength(1);
      expect(smtp.got.auth).toEqual([{ user: USER, pass: PASS }]);
      expect(smtp.got.rcpt).toEqual([`<${r.email}>`]);
      const data = smtp.got.data[0] ?? '';
      expect(header(data, 'From')).toBe('Signal Alerts <alerts@example.test>');
      expect(header(data, 'Subject')).toBe('[Signal] LIVE alert: Webhook handler failed');
      const ob = await env.q<{ id: string; status: string; provider_message_id: string | null }>('SELECT id, status, provider_message_id FROM email_outbox WHERE project_id = $1', [t.projectId]);
      expect(ob).toMatchObject([{ status: 'sent', provider_message_id: null }]);
      expect(header(data, 'Message-ID')).toBe(`<${ob[0]?.id}@example.test>`);
    } finally {
      w.kill('SIGTERM');
      await smtp.close();
    }
    expect(await w.exit).toBe(STOPPED);
    for (const secret of [PASS, SECRET, r.email, USER]) expect(w.out()).not.toContain(secret);
  }, 60_000);

  it('invalid config → exits non-zero, names the keys, never the values', async () => {
    const w = spawnWorker({ APP_ENV: 'test', WORKER_DATABASE_URL: 'not-a-url-SECRETVALUE', SLOW_RATIO: '7' });
    expect(await w.exit).not.toBe(0);
    expect(w.out()).toMatch(/WORKER_DATABASE_URL/);
    expect(w.out()).toMatch(/SLOW_RATIO/);
    expect(w.out()).not.toContain('SECRETVALUE');
  }, 30_000);

  it('refuses a non-allowlisted database host outside production (assertSafeDb)', async () => {
    const w = spawnWorker({ APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://u:p@db.prod.example.com:5432/x' });
    expect(await w.exit).not.toBe(0);
    expect(w.out()).toMatch(/not allowlisted/);
  }, 30_000);
});
