import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// What the browser dashboard needs from the API (P1.9): origin allowlist, response headers, paged lists, ping status.

const DASHBOARD = 'http://localhost:5173';
const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321', DASHBOARD_ORIGINS: DASHBOARD };

let db: TestDatabase;
let keys: Keys;
const clock = new FakeClock('2026-06-01T12:00:00Z');
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
});
afterAll(async () => {
  await db.drop();
});

function build(env: Record<string, string> = {}): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({
    config: parseConfig({ ...baseEnv, ...env }), pool: db.poolAs('api'),
    logger: createLogger({ level: 'silent', name: 'test' }), verifyToken, clock,
  });
}

interface U { authorization: string }
async function user(): Promise<U> {
  const id = randomUUID();
  return { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
}

interface Json {
  id: string;
  secret: string;
  items: { id: string }[];
  nextCursor: string | null;
  pingSeenAt: string | null;
  environment: string;
}
async function call(app: App, headers: Partial<U>, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object): Promise<{ status: number; json: Json }> {
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  return { status: res.statusCode, json: (res.body ? JSON.parse(res.body) : null) as Json };
}
const mkProject = async (app: App, u: U, name = 'app'): Promise<string> => (await call(app, u, 'POST', '/v1/projects', { name, workflow: 'custom' })).json.id;

describe('CORS: dashboard origin only', () => {
  const preflight = (app: App, url: string, origin: string) =>
    app.inject({ method: 'OPTIONS', url, headers: { origin, 'access-control-request-method': 'DELETE', 'access-control-request-headers': 'authorization' } });

  it('allowed origin: preflight 204 + header on the real response', async () => {
    const app = build();
    const p = await preflight(app, `/v1/projects/${randomUUID()}`, DASHBOARD);
    expect(p.statusCode).toBe(204);
    expect(p.headers['access-control-allow-origin']).toBe(DASHBOARD);
    expect(p.headers['access-control-allow-methods']).toContain('DELETE');
    expect(p.headers['access-control-allow-headers']).toBe('authorization, content-type');
    const r = await app.inject({ method: 'GET', url: '/v1/projects', headers: { ...(await user()), origin: DASHBOARD } });
    expect([r.statusCode, r.headers['access-control-allow-origin'], r.headers.vary]).toEqual([200, DASHBOARD, 'Origin']);
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('a 401 from an allowed origin is still readable by the dashboard', async () => {
    const r = await build().inject({ method: 'GET', url: '/v1/me', headers: { origin: DASHBOARD } });
    expect([r.statusCode, r.headers['access-control-allow-origin']]).toEqual([401, DASHBOARD]);
  });

  it.each(['https://evil.example', 'http://localhost:5174', 'http://localhost:5173.evil.example', 'null'])('origin %s gets no CORS header', async (origin) => {
    const app = build();
    const p = await preflight(app, '/v1/projects', origin);
    expect(p.statusCode).toBe(404);
    expect(p.headers['access-control-allow-origin']).toBeUndefined();
    const r = await app.inject({ method: 'GET', url: '/v1/projects', headers: { ...(await user()), origin } });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(['/v1/ingest', '/v1/ping', '/healthz', '/v1/alerts/mute', '/v1/webhooks/email', '/v1/projectsx'])('%s is never callable cross-origin', async (url) => {
    const p = await preflight(build(), url, DASHBOARD);
    expect(p.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('no origins configured → no CORS at all', async () => {
    const p = await preflight(build({ DASHBOARD_ORIGINS: '' }), '/v1/projects', DASHBOARD);
    expect(p.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(['*', 'localhost:5173', 'http://localhost:5173/', 'http://localhost:5173/app', 'ftp://host'])('config refuses origin %s', (origin) => {
    expect(() => parseConfig({ ...baseEnv, DASHBOARD_ORIGINS: origin })).toThrow('DASHBOARD_ORIGINS');
  });

  it('config refuses a plain-http origin outside dev/test', () => {
    const prod = { ...baseEnv, APP_ENV: 'staging', SUPABASE_URL: 'https://x.supabase.co' };
    expect(() => parseConfig(prod)).toThrow('DASHBOARD_ORIGINS');
    expect(parseConfig({ ...prod, DASHBOARD_ORIGINS: 'https://app.example.com' }).dashboardOrigins).toEqual(['https://app.example.com']);
  });
});

describe('security headers', () => {
  it.each(['/healthz', '/v1/projects', '/nope'])('%s: CSP, HSTS, nosniff, referrer policy', async (url) => {
    const r = await build().inject({ method: 'GET', url });
    expect(r.headers).toMatchObject({
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    expect(r.headers['strict-transport-security']).toContain('max-age=');
  });
});

describe('paged lists (keyset)', () => {
  /** Walk every page of `limit`, running `between` after the first one. */
  async function walk(app: App, u: U, url: string, limit: number, between?: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r: { status: number; json: Json } = await call(app, u, 'GET', `${url}?limit=${limit}${cursor === null ? '' : `&cursor=${cursor}`}`);
      expect(r.status).toBe(200);
      expect(r.json.items.length).toBeLessThanOrEqual(limit);
      seen.push(...r.json.items.map((i) => i.id));
      if (page === 0) await between?.();
      cursor = r.json.nextCursor;
      if (cursor === null) return seen;
    }
    throw new Error('pagination did not end');
  }

  it('projects: newest first; an insert mid-walk neither repeats nor drops a row', async () => {
    const app = build();
    const u = await user();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push(await mkProject(app, u));
    expect(await walk(app, u, '/v1/projects', 2, () => mkProject(app, u))).toEqual([...made].reverse());
  });

  it('keys: revoked keys accumulate and stay reachable page by page', async () => {
    const app = build({ RATE_LIMIT_KEY_CREATE_PER_MINUTE: '100' });
    const u = await user();
    const url = `/v1/projects/${await mkProject(app, u)}/environments/test/keys`;
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      const k = await call(app, u, 'POST', url, { label: `k${i}` });
      made.push(k.json.id);
      await call(app, u, 'DELETE', `${url}/${k.json.id}`);
    }
    expect(await walk(app, u, url, 2)).toEqual([...made].reverse());
  });

  it('monitors and recipients: oldest first, every row once', async () => {
    const app = build({ ALERT_TOKEN_SECRET: 'x'.repeat(32), RATE_LIMIT_RECIPIENT_PER_MINUTE: '100' });
    const u = await user();
    const pid = await mkProject(app, u);
    const monitors: string[] = [];
    const recipients: string[] = [];
    for (let i = 0; i < 3; i++) {
      monitors.push((await call(app, u, 'POST', `/v1/projects/${pid}/environments/live/monitors`, { name: `m${i}`, url: 'https://example.com/health' })).json.id);
      recipients.push((await call(app, u, 'POST', `/v1/projects/${pid}/alert-recipients`, { email: `r${i}@example.com` })).json.id);
    }
    expect(await walk(app, u, `/v1/projects/${pid}/environments/live/monitors`, 1)).toEqual(monitors);
    expect(await walk(app, u, `/v1/projects/${pid}/alert-recipients`, 1)).toEqual(recipients);
  });

  it.each(['?limit=0', '?limit=101', '?cursor=garbage', '?page=2'])('%s → 400 on every list', async (q) => {
    const app = build();
    const u = await user();
    const pid = await mkProject(app, u);
    for (const url of ['/v1/projects', `/v1/projects/${pid}/environments/test/keys`, `/v1/projects/${pid}/environments/test/monitors`, `/v1/projects/${pid}/alert-recipients`]) {
      expect((await call(app, u, 'GET', url + q)).status, url).toBe(400);
    }
  });
});

describe('ping status (setup wizard)', () => {
  it('pingSeenAt: null → set by an SDK ping, per environment; repeat pings move it forward', async () => {
    const app = build();
    const u = await user();
    const pid = await mkProject(app, u);
    const setup = async (env: string) => (await call(app, u, 'GET', `/v1/projects/${pid}/environments/${env}/setup`)).json;
    expect((await setup('test')).pingSeenAt).toBeNull();

    const key = (await call(app, u, 'POST', `/v1/projects/${pid}/environments/test/keys`, { label: 'k' })).json.secret;
    const sdk = { authorization: `Bearer ${key}` };
    expect((await call(app, sdk, 'POST', '/v1/ping')).json).toMatchObject({ environment: 'test' });
    const first = (await setup('test')).pingSeenAt;
    expect(first).toBe(clock.now().toISOString());
    expect((await setup('live')).pingSeenAt).toBeNull();

    clock.advance(1000);
    await Promise.all([call(app, sdk, 'POST', '/v1/ping'), call(app, sdk, 'POST', '/v1/ping')]);
    expect((await setup('test')).pingSeenAt).toBe(clock.now().toISOString());
    expect((await db.admin.query('SELECT 1 FROM env_pings WHERE project_id = $1', [pid])).rows).toHaveLength(1);
  });
});
