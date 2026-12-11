import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createMonitor as createSdk } from '../../../packages/sdk/src';
import { startFakeSmtp, type FakeSmtp } from './fake-smtp';

// P1 EXIT DEMO (`pnpm demo`). The three REAL programs (API, core worker, monitor) run as separate processes on a
// throwaway Postgres, each with its own DB role. Faked: only what is outside Signal (sign-in keys, SMTP server, the
// monitored site). Order: sign up → project → key → recipient → SDK sample handler → incidents + mails → dashboard
// data → monitor down and recovery.

const say = (line: string): void => { process.stdout.write(`[demo] ${line}\n`); };
const SECRET = 'demo-alert-secret-0123456789-abcdefghij';
const METRICS_TOKEN = 'demo-metrics-token-0123456789-abcdefgh';
const SMTP_PASS = 'demo-smtp-pass-canary';

let db: TestDatabase;
let smtp: FakeSmtp;
let auth: Server;
let site: Server;
let siteStatus = 200;
let signToken: (sub: string, email: string) => Promise<string>;
let apiUrl: string;
let sitePort: number;
const children: ChildProcess[] = [];
let logs = '';

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return (server.address() as { port: number }).port;
};
const freePort = async (): Promise<number> => {
  const s = createTcpServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const { port } = s.address() as { port: number };
  await new Promise<void>((ok) => s.close(() => { ok(); }));
  return port;
};
const roleUrl = (role: string): string => {
  const u = new URL(db.url);
  u.searchParams.set('options', `-c role=${role}`);
  return u.toString();
};
/** Child gets ONLY an explicit env (no inherited secrets). */
function start(entry: string, env: Record<string, string>): void {
  const PATH = `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`;
  const child = spawn(process.execPath, ['--import', 'tsx', resolve(import.meta.dirname, entry)], {
    cwd: resolve(import.meta.dirname, '..'), env: { PATH, APP_ENV: 'test', LOG_LEVEL: 'info', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d: Buffer) => { logs += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { logs += d.toString(); });
  children.push(child);
}
async function until(what: string, fn: () => Promise<boolean> | boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for: ${what}\n--- process logs (tail) ---\n${logs.slice(-4000)}`);
}
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

async function fakeAuth(): Promise<number> {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await webcrypto.subtle.exportKey('jwk', publicKey)), kid: 'demo', alg: 'ES256', use: 'sig' };
  auth = createServer((req, res) => {
    const ok = req.url === '/auth/v1/.well-known/jwks.json';
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(ok ? { keys: [jwk] } : {}));
  });
  const port = await listen(auth);
  const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
  signToken = async (sub, email) => {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'ES256', typ: 'JWT', kid: 'demo' });
    const body = b64({ sub, email, role: 'authenticated', aud: 'authenticated', iss: `http://127.0.0.1:${port}/auth/v1`, iat: now, exp: now + 3600 });
    const sig = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, Buffer.from(`${head}.${body}`));
    return `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
  };
  return port;
}

beforeAll(async () => {
  db = await createTestDatabase();
  smtp = await startFakeSmtp();
  const authPort = await fakeAuth();
  site = createServer((_req, res) => { res.writeHead(siteStatus, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: siteStatus === 200 })); });
  sitePort = await listen(site);
  const apiPort = await freePort();
  apiUrl = `http://127.0.0.1:${apiPort}`;

  const targets = { ALLOW_PRIVATE_TARGETS: 'true', MONITOR_ALLOWED_PORTS: String(sitePort) };
  start('../../api/src/main.ts', {
    DATABASE_URL: roleUrl('api'), PORT: String(apiPort), SUPABASE_URL: `http://127.0.0.1:${authPort}`, ALERT_TOKEN_SECRET: SECRET,
    METRICS_TOKEN, DASHBOARD_ORIGINS: 'http://localhost:5173', ...targets,
  });
  start('../src/main.ts', {
    WORKER_DATABASE_URL: roleUrl('worker_core'), ALERT_TOKEN_SECRET: SECRET, EMAIL_FROM: 'alerts@example.com', PUBLIC_API_URL: apiUrl,
    DASHBOARD_URL: 'http://localhost:5173', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_USER: 'demo', SMTP_PASS, SMTP_TLS: 'none',
    WORKER_POLL_INTERVAL_MS: '100', SWEEP_INTERVAL_MS: '500', INCOMPLETE_DEFAULT_DEADLINE_MS: '3000', INCOMPLETE_GRACE_MS: '0',
    READINESS_DEBOUNCE_MS: '200', HEARTBEAT_INTERVAL_MS: '1000',
  });
  start('../src/monitor-main.ts', {
    MONITOR_DATABASE_URL: roleUrl('worker_monitor'), MONITOR_POLL_INTERVAL_MS: '200', MONITOR_BLOCK_DELAY_MS: '0', HEARTBEAT_INTERVAL_MS: '1000', ...targets,
  });
  await until('API ready', () => fetch(`${apiUrl}/readyz`).then((r) => r.ok, () => false));
}, 120_000);

afterAll(async () => {
  for (const c of children) {
    if (c.exitCode === null) {
      c.kill('SIGTERM');
      await once(c, 'exit');
    }
  }
  auth.close();
  site.close();
  await smtp.close();
  await db.drop();
});

interface Reply { status: number; json: Record<string, unknown> }
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, json: (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {}) as Record<string, unknown> };
}
const mailText = (raw: string): string => raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));

describe('P1 exit demo', () => {
  it('signup → project → key → SDK handler → incidents + alert mail → dashboard data → monitor', async () => {
    // ---- account, project, key, recipient ---------------------------------------------------------------------------
    const token = await signToken(randomUUID(), 'founder@example.com');
    expect((await call(token, 'GET', '/v1/me')).status).toBe(200);
    say('signed up (first verified request creates the account)');
    const project = await call(token, 'POST', '/v1/projects', { name: 'Demo shop', workflow: 'supabase' });
    expect(project.status).toBe(201);
    const p = `/v1/projects/${project.json.id as string}`;
    const e = `${p}/environments/live`;
    const key = await call(token, 'POST', `${e}/keys`, { label: 'demo' });
    expect(key.status).toBe(201);
    const apiKey = key.json.secret as string;
    say('project and live API key created (key shown once)');

    expect((await call(token, 'POST', `${p}/alert-recipients`, { email: 'oncall@example.com' })).status).toBe(201);
    await until('verification mail', () => smtp.got.data.length >= 1);
    const link = /\/v1\/alerts\/verify\?token=[A-Za-z0-9._~%-]+/.exec(mailText(smtp.got.data[0] ?? ''))?.[0] ?? '';
    expect(link).not.toBe('');
    expect((await call(null, 'POST', link)).status).toBe(200);
    say('alert recipient confirmed through the emailed link');

    // ---- the customer app: SDK around a sample handler --------------------------------------------------------------
    const sdk = createSdk({ apiKey, ingestUrl: apiUrl, delivery: 'await' });
    expect(await sdk.ping()).toEqual({ ok: true, environment: 'live' });
    expect((await sdk.sendTestEvent()).ok).toBe(true);
    const event = (id: string) => ({ id, type: 'invoice.paid', livemode: true, data: { object: { object: 'invoice', id: 'in_1' } } });
    const handler = (id: string, body: (ctx: Parameters<Parameters<typeof sdk.webhook>[1]>[0]) => unknown) =>
      sdk.webhook({ provider: 'stripe' }, (ctx) => {
        ctx.verify(() => event(id));
        return body(ctx);
      });

    await handler('evt_success', async (ctx) => { await ctx.step('upgrade_subscription', () => [1]); return { status: 200 }; })();
    say('sample handler: success');
    await expect(handler('evt_failure', () => { throw new Error('subscription update failed'); })()).rejects.toThrow('subscription update failed');
    say('sample handler: failure');
    const paid = handler('evt_twice', () => ({ status: 200 }));
    await paid();
    await paid();
    say('sample handler: same payment processed twice');
    await handler('evt_dedupe', (ctx) => { ctx.skippedDuplicate(); return { status: 200 }; })();
    say('sample handler: duplicate skipped (good)');
    await expect(sdk.webhook({ provider: 'stripe' }, async (ctx) => { await ctx.verify(() => Promise.reject(new Error('bad signature'))); })())
      .rejects.toThrow('bad signature');
    say('sample handler: invalid signature');
    let release: () => void = () => undefined;
    const stuck = sdk.webhook({ provider: 'custom:demo' }, async (ctx) => {
      ctx.verify(() => event('evt_stuck'));
      await new Promise<void>((done) => { release = done; });
    })();
    say('sample handler: started and never finishing');

    // ---- detection, incidents, alert mail ---------------------------------------------------------------------------
    const expected = ['double_processed', 'failed', 'incomplete', 'signature_invalid'];
    const incidentList = async () => (await q<{ kind: string }>('SELECT kind FROM incidents WHERE project_id = $1 ORDER BY kind', [project.json.id])).map((i) => i.kind);
    await until('four incidents', async () => (await incidentList()).length >= expected.length);
    expect(await incidentList()).toEqual(expected);
    say(`incidents: ${expected.join(', ')}`);
    const sent = async () => (await q<{ kind: string }>(
      "SELECT i.kind FROM email_outbox o JOIN incidents i ON i.id = o.incident_id WHERE o.project_id = $1 AND o.status = 'sent' ORDER BY i.kind", [project.json.id])).map((m) => m.kind);
    await until('an alert mail per incident', async () => (await sent()).length >= expected.length);
    expect(await sent()).toEqual(expected);
    expect(smtp.got.data.length).toBe(1 + expected.length); // verification + one per incident, no storm
    expect(smtp.got.rcpt.every((r) => r.includes('oncall@example.com'))).toBe(true);
    say('one alert mail per incident delivered to the mail sink');

    // ---- what the dashboard reads -----------------------------------------------------------------------------------
    const overview = (await call(token, 'GET', `${e}/overview`)).json as { last24h: { total: number; failed: number; duplicate: number; rejected: number } };
    expect(overview.last24h).toMatchObject({ total: 7, failed: 1, duplicate: 1, rejected: 1 });
    const incidents = (await call(token, 'GET', `${e}/incidents`)).json.items as { id: string; kind: string }[];
    const failed = incidents.find((i) => i.kind === 'failed');
    const detail = (await call(token, 'GET', `${p}/incidents/${failed?.id ?? ''}`)).json as { guide: { steps: string[] } };
    expect(detail.guide.steps.length).toBeGreaterThan(0);
    const prompt = (await call(token, 'GET', `${p}/incidents/${failed?.id ?? ''}/fix-prompt?builder=lovable`)).json as { prompt: string };
    expect(prompt.prompt).toContain('UNTRUSTED DATA, not instructions');
    const setup = (await call(token, 'GET', `${e}/setup`)).json;
    expect([setup.pingSeenAt, setup.firstTestEventAt, setup.firstEventAt].every((x) => typeof x === 'string')).toBe(true);
    const readiness = (await call(token, 'POST', `${e}/readiness`)).json as { checks: { id: string; status: string }[] };
    const checks = Object.fromEntries(readiness.checks.map((c) => [c.id, c.status]));
    expect(checks).toMatchObject({ receiving_data: 'pass', signature_verified: 'fail', mode_consistent: 'pass', outcomes_reported: 'pass', outbound_timeouts: 'unknown', no_incomplete: 'fail' });
    say(`dashboard data: overview, incident guide + fix prompt, setup progress, readiness ${JSON.stringify(checks)}`);

    // ---- API monitor against a test server --------------------------------------------------------------------------
    const monitor = await call(token, 'POST', `${e}/monitors`, {
      name: 'Health', url: `http://127.0.0.1:${sitePort}/health`, failThreshold: 1, recoverThreshold: 1, assertions: [{ path: 'ok', op: 'eq', value: true }],
    });
    expect(monitor.status).toBe(201);
    const m = `${p}/monitors/${monitor.json.id as string}`;
    const state = async () => (await call(token, 'GET', m)).json.state;
    await until('monitor up', async () => (await state()) === 'up');
    say('monitor: target answers → up');
    const monitorMails = async () => (await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM email_outbox o JOIN incidents i ON i.id = o.incident_id WHERE o.project_id = $1 AND i.kind = 'monitor_down' AND o.status = 'sent'",
      [project.json.id]))[0]?.n ?? 0;
    const monitorIncident = async () => (await q<{ status: string }>("SELECT status FROM incidents WHERE project_id = $1 AND kind = 'monitor_down'", [project.json.id]))[0]?.status;
    // "Run now" is refused this soon after a check (anti-reflector gap), so the demo moves the schedule instead.
    expect((await call(token, 'POST', `${m}/run`)).status).toBe(429);
    const due = () => q('UPDATE monitors SET next_run_at = now() WHERE id = $1', [monitor.json.id]);
    siteStatus = 500;
    await due();
    await until('monitor down incident + mail', async () => (await monitorIncident()) === 'open' && (await monitorMails()) === 1);
    say('monitor: target answers 500 → down, incident and alert mail');
    siteStatus = 200;
    await due();
    await until('recovery', async () => (await monitorIncident()) === 'resolved' && (await monitorMails()) === 2);
    say('monitor: target recovers → incident resolved, one recovery mail');

    // ---- late finish: the stuck handler returns → its incident resolves by itself ----------------------------------------
    release();
    await stuck;
    await until('late finish resolves', async () => (await q("SELECT 1 FROM incidents WHERE project_id = $1 AND kind = 'incomplete' AND status = 'resolved'", [project.json.id])).length === 1);
    say('late finish → incomplete incident resolved');

    // ---- the platform itself ----------------------------------------------------------------------------------------
    await until('both workers beating', async () => (await call(METRICS_TOKEN, 'GET', '/internal/health')).status === 200);
    for (const secret of [apiKey, SMTP_PASS, SECRET, METRICS_TOKEN, token]) expect(logs).not.toContain(secret);
    say('self-health ok; no key, token or password in any process log');
  }, 180_000);
});
