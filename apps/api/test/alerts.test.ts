import { createHmac, randomUUID } from 'node:crypto';
import { listUndeliveredAlerts, withUserTx } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig, signMuteToken, signVerifyToken } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

const SECRET = 'a-very-long-alert-token-secret-0123456789';
const WH_KEY = Buffer.from('webhook-signing-key-0123456789').toString('base64');
const WH_SECRET = `whsec_${WH_KEY}`;
const baseEnv = {
  APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321', MAX_PROJECTS_PER_USER: '5',
  ALERT_TOKEN_SECRET: SECRET, EMAIL_WEBHOOK_SECRET: WH_SECRET, RATE_LIMIT_IP_PER_MINUTE: '10000', RATE_LIMIT_USER_PER_MINUTE: '10000', RATE_LIMIT_PUBLIC_PER_MINUTE: '10000',
};
const lines: string[] = [];
const logger = createLogger({ level: 'info', name: 'test', destination: { write: (s: string) => void lines.push(s) } });

let db: TestDatabase;
let keys: Keys;
const clock = new FakeClock('2026-06-01T12:00:00Z');
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
});
afterAll(async () => {
  await db.drop();
});

function build(env: Record<string, string | undefined> = {}): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  const merged: Record<string, string | undefined> = { ...baseEnv, ...env };
  return buildApp({ config: parseConfig(merged), pool: db.poolAs('api'), logger, verifyToken, clock });
}

async function user(): Promise<{ id: string; headers: { authorization: string } }> {
  const id = randomUUID();
  return { id, headers: { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` } };
}
type U = Awaited<ReturnType<typeof user>>;
interface Json {
  id: string; email: string; status: string; suppressed: boolean; queued: boolean; ok: boolean; replayed: boolean; ignored: boolean;
  items: { id: string; email: string; status: string; kind: string; enabled: boolean; default: boolean; overridden: boolean }[];
  error: { code: string; message: string };
}
async function call(app: App, u: U | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, ...(u ? { headers: u.headers } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null) as Json, body: res.body, headers: res.headers };
}
async function project(app: App, u: U): Promise<string> {
  return (await call(app, u, 'POST', '/v1/projects', { name: 'App', workflow: 'custom' })).json.id;
}
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
const mail = (): string => `r-${randomUUID().slice(0, 8)}@example.com`;
const addR = (app: App, u: U, pid: string, email = mail()) => call(app, u, 'POST', `/v1/projects/${pid}/alert-recipients`, { email });
const nonceOf = async (id: string): Promise<string> => (await q<{ verify_nonce: string }>('SELECT verify_nonce FROM alert_recipients WHERE id = $1', [id]))[0]?.verify_nonce ?? '';
const statusOf = async (id: string): Promise<string | undefined> => (await q<{ status: string }>('SELECT status FROM alert_recipients WHERE id = $1', [id]))[0]?.status;

describe('recipients (dashboard)', () => {
  it('add → 201 pending (+ verify job); same address → 200 same row; list never shows other projects', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await addR(app, u, pid, 'Boss@Example.com');
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ email: 'boss@example.com', status: 'pending', suppressed: false });
    expect(Object.keys(r.json).sort()).toEqual(['createdAt', 'email', 'id', 'mutedAt', 'status', 'suppressed', 'verifiedAt']); // no nonce/secret
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert' AND payload->>'transition' = 'verify'", [pid])).toHaveLength(1);
    const again = await addR(app, u, pid, 'boss@example.com');
    expect([again.status, again.json.id]).toEqual([200, r.json.id]);
    expect((await call(app, u, 'GET', `/v1/projects/${pid}/alert-recipients`)).json.items).toHaveLength(1);
  });

  it.each([
    'a@b.co\r\nBcc: x@y.zz', 'a@b.co, c@d.ee', 'x'.repeat(300) + '@a.bc', 'no-at', '<a@b.co>', '',
  ])('rejects bad address %j → 400', async (email) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await addR(app, u, pid, email);
    expect([r.status, r.json.error.code]).toEqual([400, 'invalid_request']);
  });

  it('mass assignment: status / verified / project in the body → 400, nothing stored', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    for (const extra of [{ status: 'verified' }, { verifiedAt: 'x' }, { project_id: randomUUID() }, { created_by: randomUUID() }]) {
      const r = await call(app, u, 'POST', `/v1/projects/${pid}/alert-recipients`, { email: mail(), ...extra });
      expect(r.status).toBe(400);
    }
    expect(await q('SELECT 1 FROM alert_recipients WHERE project_id = $1', [pid])).toHaveLength(0);
  });

  it('cap per project → 409; add rate-limited per user → 429 + Retry-After', async () => {
    const app = build({ ALERT_MAX_RECIPIENTS_PER_PROJECT: '2', RATE_LIMIT_RECIPIENT_PER_MINUTE: '4' });
    const u = await user();
    const pid = await project(app, u);
    expect((await addR(app, u, pid)).status).toBe(201);
    expect((await addR(app, u, pid)).status).toBe(201);
    expect((await addR(app, u, pid)).json.error.code).toBe('limit_reached');
    await addR(app, u, pid);
    const limited = await addR(app, u, pid);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('resend: 202, daily limit → 429 with Retry-After; verified recipient → 400; delete → 204 then 404', async () => {
    const app = build({ ALERT_VERIFY_MAX_PER_DAY: '2' });
    const u = await user();
    const pid = await project(app, u);
    const r = (await addR(app, u, pid)).json;
    const url = `/v1/projects/${pid}/alert-recipients/${r.id}`;
    expect((await call(app, u, 'POST', `${url}/resend`)).status).toBe(202);
    const over = await call(app, u, 'POST', `${url}/resend`);
    expect([over.status, over.json.error.code]).toEqual([429, 'rate_limited']);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [r.id]);
    expect((await call(app, u, 'POST', `${url}/resend`)).json.error.code).toBe('invalid_request');
    expect((await call(app, u, 'DELETE', url)).status).toBe(204);
    expect((await call(app, u, 'DELETE', url)).status).toBe(404);
    expect(await q("SELECT action FROM audit_log WHERE project_id = $1 AND action LIKE 'recipient.%' ORDER BY id", [pid])).toMatchObject([{ action: 'recipient.add' }, { action: 'recipient.resend' }, { action: 'recipient.remove' }]);
  });

  it("IDOR: B cannot list/add/resend/remove/test/rule A's project; foreign recipient id under B's project → 404", async () => {
    const app = build();
    const [a, b] = [await user(), await user()];
    const [pa, pb] = [await project(app, a), await project(app, b)];
    const r = (await addR(app, a, pa)).json;
    const base = `/v1/projects/${pa}`;
    for (const [m, url, body] of [
      ['GET', `${base}/alert-recipients`], ['POST', `${base}/alert-recipients`, { email: mail() }], ['POST', `${base}/alert-recipients/${r.id}/resend`],
      ['DELETE', `${base}/alert-recipients/${r.id}`], ['GET', `${base}/environments/live/alert-rules`], ['PUT', `${base}/environments/live/alert-rules/failed`, { enabled: false }],
      ['POST', `${base}/environments/live/alerts/test`],
    ] as const) {
      const res = await call(app, b, m, url, body);
      expect([m, url, res.status]).toEqual([m, url, 404]);
    }
    expect((await call(app, b, 'DELETE', `/v1/projects/${pb}/alert-recipients/${r.id}`)).status).toBe(404);
    expect((await call(app, b, 'POST', `/v1/projects/${pb}/alert-recipients/${r.id}/resend`)).status).toBe(404);
    expect(await statusOf(r.id)).toBe('pending');
    expect((await call(app, a, 'GET', `${base}/alert-recipients`)).json.items).toHaveLength(1);
  });

  it('unauthenticated → 401 on every dashboard alert route', async () => {
    const app = build();
    const id = randomUUID();
    for (const [m, url] of [['GET', `/v1/projects/${id}/alert-recipients`], ['POST', `/v1/projects/${id}/alert-recipients`], ['PUT', `/v1/projects/${id}/environments/live/alert-rules/failed`], ['POST', `/v1/projects/${id}/environments/live/alerts/test`]] as const) {
      expect((await call(app, undefined, m, url)).status).toBe(401);
    }
  });
});

describe('rules + test alert', () => {
  it('lists every kind with default/overridden; PUT overrides per environment; unknown kind/env → 404; bad body → 400', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const live = (await call(app, u, 'GET', `/v1/projects/${pid}/environments/live/alert-rules`)).json.items;
    const test = (await call(app, u, 'GET', `/v1/projects/${pid}/environments/test/alert-rules`)).json.items;
    expect(live.find((x) => x.kind === 'failed')).toEqual({ kind: 'failed', enabled: true, default: true, overridden: false });
    expect(live.find((x) => x.kind === 'slow')).toMatchObject({ enabled: false, default: false });
    expect(test.every((x) => !x.enabled)).toBe(true);
    const put = await call(app, u, 'PUT', `/v1/projects/${pid}/environments/live/alert-rules/failed`, { enabled: false });
    expect(put.json).toEqual({ kind: 'failed', enabled: false, default: true, overridden: true });
    expect((await call(app, u, 'GET', `/v1/projects/${pid}/environments/live/alert-rules`)).json.items.find((x) => x.kind === 'failed')).toMatchObject({ enabled: false, overridden: true });
    expect((await call(app, u, 'GET', `/v1/projects/${pid}/environments/test/alert-rules`)).json.items.find((x) => x.kind === 'failed')).toMatchObject({ enabled: false, overridden: false });
    expect((await call(app, u, 'PUT', `/v1/projects/${pid}/environments/live/alert-rules/nope`, { enabled: true })).status).toBe(404);
    expect((await call(app, u, 'PUT', `/v1/projects/${pid}/environments/prod/alert-rules/failed`, { enabled: true })).status).toBe(404);
    expect((await call(app, u, 'PUT', `/v1/projects/${pid}/environments/live/alert-rules/failed`, { enabled: 'yes' })).status).toBe(400);
    expect((await call(app, u, 'PUT', `/v1/projects/${pid}/environments/live/alert-rules/failed`, { enabled: true, project_id: pid })).status).toBe(400);
  });

  it('send test alert: needs a verified recipient (400), then 202; rate-limited per user (429)', async () => {
    const app = build({ RATE_LIMIT_TEST_ALERT_PER_MINUTE: '2' });
    const u = await user();
    const pid = await project(app, u);
    const url = `/v1/projects/${pid}/environments/live/alerts/test`;
    expect((await call(app, u, 'POST', url)).json.error.code).toBe('invalid_request');
    const r = (await addR(app, u, pid)).json;
    await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [r.id]);
    const ok = await call(app, u, 'POST', url);
    expect([ok.status, ok.json.queued]).toEqual([202, true]);
    const limited = await call(app, u, 'POST', url);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND payload->>'transition' = 'test'", [pid])).toHaveLength(1); // dedupe: one pending
  });
});

describe('verify / mute links (public)', () => {
  async function pending(app: App): Promise<{ id: string; nonce: string; link: string }> {
    const u = await user();
    const pid = await project(app, u);
    const id = (await addR(app, u, pid)).json.id;
    const nonce = await nonceOf(id);
    return { id, nonce, link: `/v1/alerts/verify?token=${await signVerifyToken(SECRET, id, nonce)}` };
  }

  it('GET is a confirm page and changes NOTHING (mail scanners); POST verifies once; reuse → generic invalid', async () => {
    const app = build();
    const r = await pending(app);
    const get = await call(app, undefined, 'GET', r.link);
    expect(get.status).toBe(200);
    expect(get.body).toContain('<form method="post"');
    expect(await statusOf(r.id)).toBe('pending');
    for (const [h, v] of [['cache-control', 'no-store'], ['referrer-policy', 'no-referrer'], ['x-content-type-options', 'nosniff']]) expect(get.headers[h as string]).toBe(v);
    expect(String(get.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(get.body).not.toContain(r.nonce);

    const post = await app.inject({ method: 'POST', url: r.link, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
    expect(post.statusCode).toBe(200);
    expect(post.body).toContain('Email confirmed');
    expect(await statusOf(r.id)).toBe('verified');
    const again = await call(app, undefined, 'POST', r.link);
    expect([again.status, again.body]).toEqual([400, expect.stringContaining('invalid or has expired')]);
    expect(await nonceOf(r.id)).not.toBe(r.nonce);
  });

  it('forged / wrong-secret / tampered / expired / unknown-recipient / resend-invalidated tokens are all the SAME 400', async () => {
    const app = build();
    const r = await pending(app);
    const good = await signVerifyToken(SECRET, r.id, r.nonce);
    const bodies = new Set<string>();
    const attempts = [
      `${r.id}.${'A'.repeat(43)}`,
      await signVerifyToken('z'.repeat(40), r.id, r.nonce),
      `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`,
      await signVerifyToken(SECRET, r.id, 'f'.repeat(64)), // wrong nonce
      await signVerifyToken(SECRET, randomUUID(), r.nonce), // unknown recipient
      await signMuteToken(SECRET, r.id), // other purpose
      'garbage', '',
    ];
    for (const t of attempts) {
      const res = await call(app, undefined, 'POST', `/v1/alerts/verify?token=${encodeURIComponent(t)}`);
      expect(res.status).toBe(400);
      bodies.add(res.body);
    }
    expect(bodies.size).toBe(1);
    expect(await statusOf(r.id)).toBe('pending');

    await q("UPDATE alert_recipients SET verify_expires_at = $2 WHERE id = $1", [r.id, new Date(clock.now().getTime() - 1000).toISOString()]);
    expect((await call(app, undefined, 'POST', r.link)).status).toBe(400); // expired
    expect(await statusOf(r.id)).toBe('pending');
  });

  it('a resend kills the previous link', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const id = (await addR(app, u, pid)).json.id;
    const old = `/v1/alerts/verify?token=${await signVerifyToken(SECRET, id, await nonceOf(id))}`;
    await call(app, u, 'POST', `/v1/projects/${pid}/alert-recipients/${id}/resend`);
    expect((await call(app, undefined, 'POST', old)).status).toBe(400);
    expect((await call(app, undefined, 'POST', `/v1/alerts/verify?token=${await signVerifyToken(SECRET, id, await nonceOf(id))}`)).status).toBe(200);
  });

  it('mute: GET confirms, POST mutes (also as RFC 8058 one-click form); idempotent; same page for pending; bad token 400', async () => {
    const app = build();
    const r = await pending(app);
    await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [r.id]);
    const url = `/v1/alerts/mute?token=${await signMuteToken(SECRET, r.id)}`;
    expect((await call(app, undefined, 'GET', url)).body).toContain('Stop emails');
    expect(await statusOf(r.id)).toBe('verified');
    const oneClick = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(oneClick.statusCode).toBe(200);
    expect(await statusOf(r.id)).toBe('muted');
    expect((await call(app, undefined, 'POST', url)).status).toBe(200);
    expect((await call(app, undefined, 'POST', `/v1/alerts/mute?token=${await signMuteToken('z'.repeat(40), r.id)}`)).status).toBe(400);
    const p2 = await pending(app);
    const pm = await call(app, undefined, 'POST', `/v1/alerts/mute?token=${await signMuteToken(SECRET, p2.id)}`);
    expect(pm.status).toBe(200);
    expect(await statusOf(p2.id)).toBe('pending'); // cannot mute (and so cannot "verify by muting") an unconfirmed address
  });

  it('secret not configured → 503 (fail closed); per-IP rate limit → 429', async () => {
    const off = build({ ALERT_TOKEN_SECRET: undefined });
    expect((await call(off, undefined, 'GET', '/v1/alerts/verify?token=x')).status).toBe(503);
    expect((await call(off, undefined, 'GET', '/v1/alerts/mute?token=x')).status).toBe(503);
    expect((await call(off, undefined, 'POST', '/v1/alerts/mute?token=x')).status).toBe(503);
    const app = build({ RATE_LIMIT_PUBLIC_PER_MINUTE: '3' });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await call(app, undefined, 'GET', '/v1/alerts/verify?token=x')).status);
    expect(codes).toEqual([400, 400, 400, 429, 429]);
  });

  it('pages carry no request data (no reflected input)', async () => {
    const app = build();
    const res = await call(app, undefined, 'GET', `/v1/alerts/verify?token=${encodeURIComponent('"><script>alert(1)</script>')}`);
    expect(res.body).not.toContain('script>alert');
  });
});

describe('inbound email webhook (bounce / complaint)', () => {
  const body = (type: string, to: string[], bounceType?: string): string =>
    JSON.stringify({ type, created_at: '2026-06-01T12:00:00Z', data: { to, ...(bounceType ? { bounce: { type: bounceType } } : {}) } });
  function signed(raw: string, o: { id?: string; ts?: number; key?: string } = {}): Record<string, string> {
    const id = o.id ?? `msg_${randomUUID().replace(/-/g, '')}`;
    const ts = String(o.ts ?? Math.floor(clock.now().getTime() / 1000));
    const sig = createHmac('sha256', Buffer.from(o.key ?? WH_KEY, 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
    return { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` };
  }
  const post = (app: App, raw: string, headers: Record<string, string>) => app.inject({ method: 'POST', url: '/v1/webhooks/email', headers, payload: raw });
  const suppressed = async (email: string): Promise<boolean> => (await q('SELECT 1 FROM email_suppressions WHERE email = $1', [email])).length === 1;

  it('hard bounce suppresses the address (any case) across projects; replay of the same event is a no-op', async () => {
    const app = build();
    const addr = mail();
    const raw = body('email.bounced', [addr.toUpperCase(), mail()], 'Permanent');
    const h = signed(raw);
    const r1 = await post(app, raw, h);
    expect([r1.statusCode, r1.json()]).toEqual([200, { ok: true, replayed: false }]);
    expect(await suppressed(addr)).toBe(true);
    const r2 = await post(app, raw, h);
    expect([r2.statusCode, r2.json()]).toEqual([200, { ok: true, replayed: true }]);
    // the recipient now shows as suppressed on the dashboard
    const u = await user();
    const pid = await project(app, u);
    await addR(app, u, pid, addr);
    expect((await call(app, u, 'GET', `/v1/projects/${pid}/alert-recipients`)).json.items[0]).toMatchObject({ email: addr, suppressed: true });
  });

  it('spam complaint suppresses; soft bounce and other events are acknowledged and ignored', async () => {
    const app = build();
    const [c, s, d] = [mail(), mail(), mail()];
    const rc = body('email.complained', [c]);
    expect((await post(app, rc, signed(rc))).statusCode).toBe(200);
    const rs = body('email.bounced', [s], 'Temporary');
    expect((await post(app, rs, signed(rs))).json()).toMatchObject({ ignored: true });
    const rd = body('email.delivered', [d]);
    expect((await post(app, rd, signed(rd))).json()).toMatchObject({ ignored: true });
    expect([await suppressed(c), await suppressed(s), await suppressed(d)]).toEqual([true, false, false]);
  });

  it('bad / missing / stale / future signature, wrong secret, altered body → 401 and nothing stored', async () => {
    const app = build();
    const addr = mail();
    const raw = body('email.bounced', [addr], 'Permanent');
    const now = Math.floor(clock.now().getTime() / 1000);
    const cases: [string, Record<string, string>, string][] = [
      ['wrong key', signed(raw, { key: Buffer.from('other-key').toString('base64') }), raw],
      ['stale', signed(raw, { ts: now - 6 * 60 }), raw],
      ['future', signed(raw, { ts: now + 6 * 60 }), raw],
      ['altered body', signed(raw), raw.replace(addr, mail())],
      ['no signature', { 'content-type': 'application/json' }, raw],
      ['garbage signature', { ...signed(raw), 'svix-signature': 'v1,AAAA v2,BBBB' }, raw],
      ['bad id charset', signed(raw, { id: 'msg bad id!' }), raw],
    ];
    for (const [name, headers, payload] of cases) {
      const res = await post(app, payload, headers);
      expect([name, res.statusCode, (res.json<Json>()).error.code]).toEqual([name, 401, 'unauthenticated']);
    }
    expect(await suppressed(addr)).toBe(false);
    // a rotation window: one valid signature among several is enough
    const h = signed(raw);
    h['svix-signature'] = `v1,AAAAAAAA ${h['svix-signature']}`;
    expect((await post(app, raw, h)).statusCode).toBe(200);
    expect(await suppressed(addr)).toBe(true);
  });

  it('malformed JSON / schema → 400 (after a valid signature); webhook secret unset → 503; oversize → 413', async () => {
    const app = build();
    const junk = '{"type": 1';
    expect((await post(app, junk, signed(junk))).statusCode).toBe(400);
    const wrong = JSON.stringify({ type: 'email.bounced', data: { to: 'not-an-array' } });
    expect((await post(app, wrong, signed(wrong))).statusCode).toBe(400);
    const raw = body('email.bounced', [mail()], 'Permanent');
    expect((await post(build({ EMAIL_WEBHOOK_SECRET: undefined }), raw, signed(raw))).statusCode).toBe(503);
    const big = JSON.stringify({ type: 'x', data: { to: [], pad: 'a'.repeat(70_000) } });
    expect((await post(app, big, signed(big))).statusCode).toBe(413);
  });

  it('addresses in the event that are not valid mailboxes are dropped, valid ones kept (no header-ish junk stored)', async () => {
    const app = build();
    const good = mail();
    const raw = body('email.bounced', [good, 'a@b.co\r\nBcc: x@y.zz', 'not-an-address'], 'Permanent');
    expect((await post(app, raw, signed(raw))).statusCode).toBe(200);
    expect((await q<{ email: string }>('SELECT email FROM email_suppressions WHERE email = $1 OR email ~ $2 OR email = $3 OR email LIKE $4', [good, '[\\r\\n]', 'not-an-address', '%@y.zz'])).map((x) => x.email)).toEqual([good]);
  });

  it('logs never contain tokens or secrets from these flows', () => {
    const out = lines.join('');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(WH_KEY);
    expect(out).not.toMatch(/token=[A-Za-z0-9_-]{20}/);
  });
});

describe('undelivered alerts', () => {
  interface Undelivered { id: string; kind: string; environment: string | null; recipientId: string; reason: string }
  const SMTP_ERROR = 'EmailSendError: 550 from smtp.internal.example';
  const list = async (app: App, u: U, pid: string, query = '') => {
    const r = await call(app, u, 'GET', `/v1/projects/${pid}/alerts/undelivered${query}`);
    return { status: r.status, body: r.body, ...(r.json as unknown as { items: Undelivered[]; nextCursor: string | null }) };
  };
  async function outbox(pid: string, rid: string, o: { kind?: string; status: string; error?: string; env?: string; at?: string }): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO email_outbox (project_id, recipient_id, kind, dedupe_key, status, snapshot, last_error, sent_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::text, jsonb_build_object('env', $6::text), $7, CASE WHEN $5::text = 'sent' THEN now() END, $8, $8) RETURNING id`,
      [pid, rid, o.kind ?? 'opened', randomUUID(), o.status, o.env ?? 'live', o.error ?? null, o.at ?? '2026-06-01T10:00:00Z'],
    );
    return rows[0]?.id ?? '';
  }
  async function setup() {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const rid = (await addR(app, u, pid)).json.id;
    return { app, u, pid, rid };
  }

  it('lists failed + suppressed only, labelled by environment; no error text or address', async () => {
    const { app, u, pid, rid } = await setup();
    const failed = await outbox(pid, rid, { status: 'failed', error: SMTP_ERROR, env: 'test', kind: 'test', at: '2026-06-01T10:03:00Z' });
    const suppressed = await outbox(pid, rid, { status: 'cancelled', error: 'address suppressed (bounce or complaint)', at: '2026-06-01T10:02:00Z' });
    const verify = await outbox(pid, rid, { status: 'failed', kind: 'verify', at: '2026-06-01T10:01:00Z' });
    for (const hidden of [{ status: 'sent' }, { status: 'pending' }, { status: 'cancelled', error: 'recipient muted' }]) await outbox(pid, rid, hidden);

    const r = await list(app, u, pid);
    expect(r.status).toBe(200);
    expect(r.items.map((x) => [x.id, x.reason, x.environment])).toEqual([
      [failed, 'send_failed', 'test'], [suppressed, 'address_suppressed', 'live'], [verify, 'send_failed', null],
    ]);
    expect(Object.keys(r.items[0] ?? {}).sort()).toEqual(['createdAt', 'environment', 'failedAt', 'id', 'incidentId', 'kind', 'reason', 'recipientId']);
    expect(r.body).not.toContain('smtp.internal');
    expect(r.body).not.toContain('@');
  });

  it('a failed verification mail drops off once the address is verified; other failures stay', async () => {
    const { app, u, pid, rid } = await setup();
    const verify = await outbox(pid, rid, { status: 'failed', kind: 'verify', at: '2026-06-01T10:01:00Z' });
    const alert = await outbox(pid, rid, { status: 'failed', at: '2026-06-01T10:00:00Z' });
    expect((await list(app, u, pid)).items.map((x) => x.id)).toEqual([verify, alert]);
    await q("UPDATE alert_recipients SET status = 'verified', verified_at = now() WHERE id = $1", [rid]);
    expect((await list(app, u, pid)).items.map((x) => x.id)).toEqual([alert]);
  });

  it("only the addressed project; another user → 404; their rows never leak", async () => {
    const a = await setup();
    const pid2 = await project(a.app, a.u);
    const rid2 = (await addR(a.app, a.u, pid2)).json.id;
    const mine = await outbox(a.pid, a.rid, { status: 'failed' });
    await outbox(pid2, rid2, { status: 'failed' });
    expect((await list(a.app, a.u, a.pid)).items.map((x) => x.id)).toEqual([mine]);
    const b = await user();
    expect((await list(a.app, b, a.pid)).status).toBe(404);
    expect((await list(a.app, b, await project(a.app, b))).items).toEqual([]);
  });

  it('keyset pages: same timestamp, every row once; bad query → 400', async () => {
    const { app, u, pid, rid } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await outbox(pid, rid, { status: 'failed' }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof list>> = await list(app, u, pid, `?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`);
      seen.push(...p.items.map((x) => x.id));
      cursor = p.nextCursor;
    } while (cursor !== null);
    expect([...seen].sort()).toEqual([...ids].sort());
    for (const bad of ['?limit=0', '?limit=101', '?cursor=zzzz', '?status=sent']) expect((await list(app, u, pid, bad)).status).toBe(400);
  });

  it('database: api reads own rows only, no private columns, no writes', async () => {
    const { u, pid, rid } = await setup();
    await outbox(pid, rid, { status: 'failed' });
    const api = db.poolAs('api');
    expect((await api.query('SELECT id FROM email_outbox')).rows).toEqual([]); // no user ctx → nothing
    await expect(api.query('SELECT dedupe_key FROM email_outbox')).rejects.toMatchObject({ code: '42501' });
    await expect(api.query('SELECT provider_message_id FROM email_outbox')).rejects.toMatchObject({ code: '42501' });
    await expect(api.query("UPDATE email_outbox SET status = 'sent'")).rejects.toMatchObject({ code: '42501' });
    await expect(api.query('DELETE FROM email_outbox')).rejects.toMatchObject({ code: '42501' });
    const asOwner = await withUserTx(api, u.id, (tx) => listUndeliveredAlerts(tx, { projectId: pid, limit: 10 }));
    const asStranger = await withUserTx(api, randomUUID(), (tx) => listUndeliveredAlerts(tx, { projectId: pid, limit: 10 })); // route check bypassed: RLS holds
    expect([asOwner.items.length, asStranger.items.length]).toEqual([1, 0]);
  });
});
