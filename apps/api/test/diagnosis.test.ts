import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P2.6 dashboard API of the webhook diagnosis and the endpoint check: ownership (404), validation (strict body, URL deny list), rate limit.
const baseEnv = {
  APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321', MAX_PROJECTS_PER_USER: '5',
  ALERT_TOKEN_SECRET: 'a-very-long-alert-token-secret-0123456789', EMAIL_WEBHOOK_SECRET: `whsec_${Buffer.from('webhook-signing-key-0123456789').toString('base64')}`,
  RATE_LIMIT_IP_PER_MINUTE: '10000', RATE_LIMIT_USER_PER_MINUTE: '10000', RATE_LIMIT_PUBLIC_PER_MINUTE: '10000',
};
const logger = createLogger({ level: 'silent', name: 'test' });
let db: TestDatabase;
let keys: Keys;
const clock = new FakeClock('2026-06-01T12:00:00Z');
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
}, 120_000);
afterAll(async () => {
  await db.drop();
});

function build(env: Record<string, string | undefined> = {}): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({ config: parseConfig({ ...baseEnv, ...env }), pool: db.poolAs('api'), logger, verifyToken, clock });
}
async function user(): Promise<{ id: string; headers: { authorization: string } }> {
  const id = randomUUID();
  return { id, headers: { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` } };
}
type U = Awaited<ReturnType<typeof user>>;
interface Json { id: string; error: { code: string }; [k: string]: unknown }
async function call(app: App, u: U | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, ...(u ? { headers: u.headers } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null) as Json };
}
const project = async (app: App, u: U): Promise<string> => (await call(app, u, 'POST', '/v1/projects', { name: 'App', workflow: 'supabase' })).json.id;
const diag = (pid: string, env = 'live'): string => `/v1/projects/${pid}/environments/${env}/diagnosis`;
const URL_OK = 'https://abc.example.com/functions/v1/stripe-webhook';

const seed = async (pid: string, kind: 'test' | 'live', n: number, o: { signature?: string; outcome?: string | null; ageMs?: number } = {}): Promise<void> => {
  const env = (await db.admin.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [pid, kind])).rows[0]?.id;
  if (env === undefined) throw new Error('no environment');
  for (let i = 0; i < n; i++) {
    const at = new Date(clock.now().getTime() - (o.ageMs ?? 60_000) - i).toISOString();
    await db.admin.query(
      `INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, signature, outcome, first_received_at, last_received_at) VALUES ($1, $2, $3, 'stripe', $4, $5, $6, $6)`,
      [pid, env, randomUUID(), o.signature ?? 'valid', o.outcome === undefined ? 'processed' : o.outcome, at]);
  }
};

describe('GET diagnosis', () => {
  it('a new project: never any event, ranked hypotheses, honest limits, no probe', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'GET', diag(pid));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ scenario: 'never_any_event', probe: { configured: false, url: null, class: 'no_probe' } });
    const h = r.json.hypotheses as { rank: number; basis: string }[];
    expect(h.length).toBeGreaterThan(0);
    expect(h.every((x, i) => x.rank === i + 1 && x.basis === 'hypothesis')).toBe(true);
    expect((r.json.cannotKnow as string[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(r.json)).not.toMatch(/project_?id|environment_?id|"id":"[0-9a-f-]{36}"/); // no internal ids in the answer
  });

  it('test events but nothing in live → "only the other mode"; signatures all invalid → secret first; test and live never mix', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    await seed(pid, 'test', 3);
    expect((await call(app, u, 'GET', diag(pid, 'live'))).json).toMatchObject({ scenario: 'only_other_mode' });
    expect((await call(app, u, 'GET', diag(pid, 'test'))).json).toMatchObject({ scenario: 'no_problem_seen' });
    await seed(pid, 'live', 4, { signature: 'invalid', outcome: null });
    const live = await call(app, u, 'GET', diag(pid, 'live'));
    expect(live.json).toMatchObject({ scenario: 'all_signatures_invalid' });
    expect((live.json.hypotheses as { id: string }[])[0]?.id).toBe('wrong_signing_secret');
  });

  it('events that stopped a few days ago → stopped', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    await seed(pid, 'live', 2, { ageMs: 3 * 86_400_000 });
    expect((await call(app, u, 'GET', diag(pid))).json).toMatchObject({ scenario: 'events_stopped' });
  });

  it('another user gets 404; no session 401; a bad environment 404; an API key cannot use it', async () => {
    const app = build();
    const owner = await user();
    const other = await user();
    const pid = await project(app, owner);
    expect((await call(app, other, 'GET', diag(pid))).status).toBe(404);
    expect((await call(app, undefined, 'GET', diag(pid))).status).toBe(401);
    expect((await call(app, owner, 'GET', diag(pid, 'staging'))).status).toBe(404);
    expect((await app.inject({ method: 'GET', url: diag(pid), headers: { authorization: `Bearer sig_test_${'A'.repeat(43)}` } })).statusCode).toBe(401);
  });
});

describe('PUT / run / DELETE probe', () => {
  it('set → appears in the diagnosis as pending → run → delete → gone; the answer has no ids', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const put = await call(app, u, 'PUT', `${diag(pid)}/probe`, { url: URL_OK });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ configured: true, url: URL_OK, class: 'pending', status: null, checkedAt: null });
    expect(Object.keys(put.json).sort()).toEqual(['checkedAt', 'class', 'configured', 'nextRunAt', 'status', 'url']);
    const g = await call(app, u, 'GET', diag(pid));
    expect(g.json.probe).toMatchObject({ configured: true, url: URL_OK, class: 'pending' });
    expect((g.json.notes as string[]).join(' ')).toMatch(/has not run yet/);
    expect((await call(app, u, 'POST', `${diag(pid)}/probe/run`)).status).toBe(202);
    expect((await call(app, u, 'DELETE', `${diag(pid)}/probe`)).status).toBe(204);
    expect((await call(app, u, 'GET', diag(pid))).json.probe).toMatchObject({ configured: false });
    expect((await call(app, u, 'DELETE', `${diag(pid)}/probe`)).status).toBe(404);
    expect((await call(app, u, 'POST', `${diag(pid)}/probe/run`)).status).toBe(404);
  });

  it.each([
    ['unknown field', { url: URL_OK, enabled: false }],
    ['mass assignment', { url: URL_OK, projectId: randomUUID(), kind: 'http' }],
    ['no url', {}],
    ['url is not a string', { url: 5 }],
    ['not a URL', { url: 'hello' }],
    ['ftp', { url: 'ftp://abc.example.com/x' }],
    ['credentials in the URL', { url: 'https://user:pw@abc.example.com/x' }],
    ['loopback', { url: 'http://127.0.0.1/x' }],
    ['private address', { url: 'http://10.0.0.5/x' }],
    ['cloud metadata address', { url: 'http://169.254.169.254/latest' }],
    ['localhost name', { url: 'http://localhost/x' }],
    ['odd port', { url: 'https://abc.example.com:6379/x' }],
    ['over 2048 characters', { url: `https://abc.example.com/${'a'.repeat(2100)}` }],
  ])('rejects: %s → 400 invalid_request, nothing stored', async (_n, payload) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'PUT', `${diag(pid)}/probe`, payload);
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('invalid_request');
    expect((await call(app, u, 'GET', diag(pid))).json.probe).toMatchObject({ configured: false });
  });

  it('another user gets 404 on every probe call, and changes nothing', async () => {
    const app = build();
    const owner = await user();
    const other = await user();
    const pid = await project(app, owner);
    await call(app, owner, 'PUT', `${diag(pid)}/probe`, { url: URL_OK });
    expect((await call(app, other, 'PUT', `${diag(pid)}/probe`, { url: 'https://evil.example.com/x' })).status).toBe(404);
    expect((await call(app, other, 'POST', `${diag(pid)}/probe/run`)).status).toBe(404);
    expect((await call(app, other, 'DELETE', `${diag(pid)}/probe`)).status).toBe(404);
    expect((await call(app, owner, 'GET', diag(pid))).json.probe).toMatchObject({ url: URL_OK });
    expect((await call(app, undefined, 'PUT', `${diag(pid)}/probe`, { url: URL_OK })).status).toBe(401);
  });

  it('is not in the API monitors list, and not counted as an API monitor', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    await call(app, u, 'PUT', `${diag(pid)}/probe`, { url: URL_OK });
    const list = await call(app, u, 'GET', `/v1/projects/${pid}/environments/live/monitors`);
    expect(list.json).toMatchObject({ items: [] });
  });

  it('writes are rate limited per user (the diagnosis read is not)', async () => {
    const app = build({ RATE_LIMIT_MONITOR_PER_MINUTE: '2' });
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'PUT', `${diag(pid)}/probe`, { url: URL_OK })).status).toBe(200);
    expect((await call(app, u, 'PUT', `${diag(pid)}/probe`, { url: URL_OK })).status).toBe(200);
    expect((await call(app, u, 'PUT', `${diag(pid)}/probe`, { url: URL_OK })).status).toBe(429);
    expect((await call(app, u, 'GET', diag(pid))).status).toBe(200);
  });
});
