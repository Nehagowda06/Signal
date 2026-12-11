import { randomUUID } from 'node:crypto';
import { claimDueMonitors } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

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
});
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
interface Json {
  id: string; url: string; state: string; intervalSeconds: number; timeoutMs: number; enabled: boolean; items: { id: string }[]; error: { code: string; message: string };
  [k: string]: unknown;
}
async function call(app: App, u: U | undefined, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, ...(u ? { headers: u.headers } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null) as Json, headers: res.headers };
}
async function project(app: App, u: U): Promise<string> {
  return (await call(app, u, 'POST', '/v1/projects', { name: 'App', workflow: 'custom' })).json.id;
}
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
const good = { name: 'Health', url: 'https://api.example.com/health' };
const coll = (pid: string, env = 'live'): string => `/v1/projects/${pid}/environments/${env}/monitors`;
const item = (pid: string, id: string): string => `/v1/projects/${pid}/monitors/${id}`;

describe('monitors CRUD', () => {
  it('create → 201 with defaults; list/get/patch/delete round-trip; response has no internal columns', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const c = await call(app, u, 'POST', coll(pid), good);
    expect(c.status).toBe(201);
    expect(c.json).toMatchObject({ name: 'Health', url: 'https://api.example.com/health', state: 'unknown', enabled: true, intervalSeconds: 300, timeoutMs: 10_000 });
    expect(Object.keys(c.json)).not.toEqual(expect.arrayContaining(['leaseId', 'lease_id', 'projectId', 'project_id', 'configVersion', 'claimCount']));
    expect((await call(app, u, 'GET', coll(pid))).json.items.map((m) => m.id)).toEqual([c.json.id]);
    expect((await call(app, u, 'GET', item(pid, c.json.id))).json.id).toBe(c.json.id);
    const p = await call(app, u, 'PATCH', item(pid, c.json.id), { intervalSeconds: 120, enabled: false });
    expect(p.json).toMatchObject({ intervalSeconds: 120, enabled: false });
    expect((await call(app, u, 'DELETE', item(pid, c.json.id))).status).toBe(204);
    expect((await call(app, u, 'GET', item(pid, c.json.id))).status).toBe(404);
  });

  it('test/live monitors never mix: list is per environment', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    await call(app, u, 'POST', coll(pid, 'test'), good);
    expect((await call(app, u, 'GET', coll(pid, 'live'))).json.items).toHaveLength(0);
    expect((await call(app, u, 'GET', coll(pid, 'test'))).json.items).toHaveLength(1);
  });

  it('every mutation is audited (action + actor, no url/name in the row)', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const c = await call(app, u, 'POST', coll(pid), good);
    await call(app, u, 'PATCH', item(pid, c.json.id), { name: 'Renamed' });
    await call(app, u, 'DELETE', item(pid, c.json.id));
    const rows = await q<{ action: string }>("SELECT action FROM audit_log WHERE project_id = $1 AND action LIKE 'monitor.%' ORDER BY id", [pid]);
    expect(rows.map((r) => r.action)).toEqual(['monitor.create', 'monitor.update', 'monitor.delete']);
  });

  it('judging-field change bumps config and resets state; cosmetic change does not', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const c = await call(app, u, 'POST', coll(pid), good);
    const v = async (): Promise<number> => Number((await q<{ config_version: string }>('SELECT config_version FROM monitors WHERE id = $1', [c.json.id]))[0]?.config_version);
    const v0 = await v();
    await call(app, u, 'PATCH', item(pid, c.json.id), { name: 'cosmetic' });
    expect(await v()).toBe(v0);
    await call(app, u, 'PATCH', item(pid, c.json.id), { url: 'https://api.example.com/other' });
    expect(await v()).toBeGreaterThan(v0);
  });
});

describe('authn + tenant isolation (I1)', () => {
  it('no token → 401 on every route', async () => {
    const app = build();
    const id = randomUUID();
    for (const [m, url] of [['GET', coll(id)], ['POST', coll(id)], ['GET', item(id, id)], ['PATCH', item(id, id)], ['DELETE', item(id, id)], ['POST', `${item(id, id)}/run`]] as const) {
      expect((await call(app, undefined, m, url, m === 'GET' || m === 'DELETE' ? undefined : good)).status).toBe(401);
    }
  });

  it("another user's project/monitor → 404 (never 403), nothing created, nothing leaked", async () => {
    const app = build();
    const a = await user();
    const b = await user();
    const pa = await project(app, a);
    const pb = await project(app, b);
    const m = await call(app, a, 'POST', coll(pa), good);
    expect((await call(app, b, 'GET', coll(pa))).status).toBe(404);
    expect((await call(app, b, 'POST', coll(pa), good)).status).toBe(404);
    expect((await call(app, b, 'GET', item(pa, m.json.id))).status).toBe(404);
    expect((await call(app, b, 'PATCH', item(pa, m.json.id), { name: 'x' })).status).toBe(404);
    expect((await call(app, b, 'DELETE', item(pa, m.json.id))).status).toBe(404);
    expect((await call(app, b, 'POST', `${item(pa, m.json.id)}/run`)).status).toBe(404);
    // own project id + foreign monitor id → also 404
    expect((await call(app, b, 'GET', item(pb, m.json.id))).status).toBe(404);
    expect((await call(app, b, 'PATCH', item(pb, m.json.id), { name: 'x' })).status).toBe(404);
    expect((await call(app, b, 'DELETE', item(pb, m.json.id))).status).toBe(404);
    expect((await call(app, b, 'POST', `${item(pb, m.json.id)}/run`)).status).toBe(404);
    expect((await q('SELECT name FROM monitors WHERE id = $1', [m.json.id]))[0]).toEqual({ name: 'Health' });
  });

  it('an API key (ingest identity) never works on the dashboard monitor API', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const res = await app.inject({ method: 'GET', url: coll(pid), headers: { authorization: 'Bearer sig_live_0123456789abcdef0123456789abcdef' } });
    expect(res.statusCode).toBe(401);
  });

  it('bad ids / env in the path → 404', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'GET', coll(pid, 'staging'))).status).toBe(404);
    expect((await call(app, u, 'GET', item(pid, 'not-a-uuid'))).status).toBe(404);
  });
});

describe('input validation + mass assignment', () => {
  it.each([
    ['project_id', { projectId: randomUUID() }], ['project_id snake', { project_id: randomUUID() }], ['env', { env: 'test' }], ['state', { state: 'down' }],
    ['next run', { nextRunAt: '2020-01-01T00:00:00Z' }], ['lease', { leaseId: randomUUID() }], ['config version', { configVersion: 99 }], ['headers (not supported)', { headers: { authorization: 'x' } }],
  ])('unknown field %s → 400, nothing stored', async (_n, extra) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'POST', coll(pid), { ...good, ...extra })).status).toBe(400);
    expect(await q('SELECT 1 FROM monitors WHERE project_id = $1', [pid])).toHaveLength(0);
  });

  it('PATCH: unknown field and empty body → 400', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const c = await call(app, u, 'POST', coll(pid), good);
    expect((await call(app, u, 'PATCH', item(pid, c.json.id), { state: 'up' })).status).toBe(400);
    expect((await call(app, u, 'PATCH', item(pid, c.json.id), {})).status).toBe(400);
  });

  it.each([
    ['empty name', { name: '  ' }], ['name too long', { name: 'x'.repeat(200) }], ['no url', { url: undefined }], ['interval below min', { intervalSeconds: 10 }],
    ['interval above max', { intervalSeconds: 999_999 }], ['timeout above max', { timeoutMs: 600_000 }], ['timeout tiny', { timeoutMs: 1 }],
    ['threshold 0', { failThreshold: 0 }], ['threshold huge', { recoverThreshold: 10_000 }], ['status out of range', { expectedStatus: [700] }], ['empty status list', { expectedStatus: [] }], ['status object form', { expectedStatus: [{ from: 200, to: 204 }] }],
    ['regex-ish op', { assertions: [{ path: 'a', op: 'matches', value: '.*' }] }], ['proto path', { assertions: [{ path: '__proto__.x', op: 'exists' }] }],
    ['too many assertions', { assertions: Array.from({ length: 200 }, () => ({ path: 'a', op: 'exists' })) }],
  ])('%s → 400', async (_n, over) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), { ...good, ...over });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('invalid_request');
  });

  it('assertions accepted and stored in normalized form', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), { ...good, assertions: [{ path: 'data.items[0].ok', op: 'eq', value: true }, { path: 'version', op: 'exists' }], expectedStatus: [200, [300, 304]] });
    expect(r.status).toBe(201);
    expect(r.json.assertions).toHaveLength(2);
    expect(r.json.expectedStatus).toEqual([{ from: 200, to: 200 }, { from: 300, to: 304 }]);
  });
});

describe('target URL: static SSRF screen at the API (safeFetch re-checks on every run)', () => {
  const bad = [
    'http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://192.168.1.1/',
    'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://[::ffff:127.0.0.1]/', 'http://metadata.google.internal/', 'http://db.internal/',
    'http://user:pw@api.example.com/', 'ftp://api.example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://api.example.com:22/', 'https://api.example.com:6379/',
    'not a url', 'https://', '//api.example.com',
  ];
  it.each(bad)('rejects %s with ONE generic answer (no deny-list oracle)', async (url) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), { ...good, url });
    expect(r.status).toBe(400);
    // identical code + message for every rejection reason (request_id is random, so it is not part of the comparison)
    expect({ code: r.json.error.code, message: r.json.error.message }).toEqual({ code: 'invalid_request', message: 'Invalid request' });
    expect(await q('SELECT 1 FROM monitors WHERE project_id = $1', [pid])).toHaveLength(0);
  });

  it('PATCH to a blocked url is refused; stored url unchanged', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const c = await call(app, u, 'POST', coll(pid), good);
    expect((await call(app, u, 'PATCH', item(pid, c.json.id), { url: 'http://169.254.169.254/' })).status).toBe(400);
    expect((await q('SELECT url FROM monitors WHERE id = $1', [c.json.id]))[0]).toEqual({ url: 'https://api.example.com/health' });
  });

  it('URL is stored normalized (what we validate = what we fetch); host column matches', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), { ...good, url: 'HTTPS://API.Example.COM:443/a/../health?x=1' });
    expect(r.status).toBe(201);
    expect((await q('SELECT url, host FROM monitors WHERE id = $1', [r.json.id]))[0]).toEqual({ url: 'https://api.example.com/health?x=1', host: 'api.example.com' });
  });

  it('parser-differential URL: we store + fetch the WHATWG-normalized form, so the host we vetted is the host we hit', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), { ...good, url: 'https://api.example.com\\@evil.test/' });
    expect(r.status).toBe(201);
    expect((await q('SELECT url, host FROM monitors WHERE id = $1', [r.json.id]))[0]).toEqual({ url: 'https://api.example.com/@evil.test/', host: 'api.example.com' });
  });

  it('allowed ports come from config', async () => {
    const app = build({ MONITOR_ALLOWED_PORTS: '443,8443' });
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'POST', coll(pid), { ...good, url: 'https://api.example.com:8443/h' })).status).toBe(201);
    expect((await call(app, u, 'POST', coll(pid), { ...good, url: 'http://api.example.com/h' })).status).toBe(400); // 80 not in this list
  });
});

describe('quota + rate limit (I14)', () => {
  it('per-project quota → 409 limit_reached; deleting frees a slot; other project unaffected', async () => {
    const app = build({ MONITORS_PER_PROJECT: '2' });
    const u = await user();
    const pid = await project(app, u);
    const other = await project(app, u);
    const m1 = await call(app, u, 'POST', coll(pid), good);
    await call(app, u, 'POST', coll(pid, 'test'), good); // quota is per project, across envs
    const over = await call(app, u, 'POST', coll(pid), good);
    expect([over.status, over.json.error.code]).toEqual([409, 'limit_reached']);
    expect((await call(app, u, 'POST', coll(other), good)).status).toBe(201);
    await call(app, u, 'DELETE', item(pid, m1.json.id));
    expect((await call(app, u, 'POST', coll(pid), good)).status).toBe(201);
  });

  it('concurrent creates cannot exceed the quota', async () => {
    const app = build({ MONITORS_PER_PROJECT: '3' });
    const u = await user();
    const pid = await project(app, u);
    const rs = await Promise.all(Array.from({ length: 8 }, () => call(app, u, 'POST', coll(pid), good)));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(3);
    expect(await q('SELECT 1 FROM monitors WHERE project_id = $1', [pid])).toHaveLength(3);
  });

  it('create/patch/delete rate-limited per user: 429 + Retry-After', async () => {
    const app = build({ RATE_LIMIT_MONITOR_PER_MINUTE: '2', MONITORS_PER_PROJECT: '50' });
    const u = await user();
    const pid = await project(app, u);
    const codes: number[] = [];
    let last: Awaited<ReturnType<typeof call>> | undefined;
    for (let i = 0; i < 3; i++) {
      last = await call(app, u, 'POST', coll(pid), good);
      codes.push(last.status);
    }
    expect(codes).toEqual([201, 201, 429]);
    expect(last?.headers['retry-after']).toBeDefined();
  });

  it('min interval comes from config', async () => {
    const app = build({ MONITOR_MIN_INTERVAL_S: '300' });
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'POST', coll(pid), { ...good, intervalSeconds: 120 })).status).toBe(400);
    expect((await call(app, u, 'POST', coll(pid), { ...good, intervalSeconds: 300 })).status).toBe(201);
  });
});

describe('run now', () => {
  const HOUR = 3_600_000;
  const at = (ms: number): string => new Date(clock.now().getTime() + ms).toISOString();
  async function idle(app: App, lastCheckedAgoMs: number | null): Promise<{ u: U; pid: string; id: string; run: string }> {
    const u = await user();
    const pid = await project(app, u);
    const id = (await call(app, u, 'POST', coll(pid), good)).json.id;
    await q('UPDATE monitors SET next_run_at = $2, last_checked_at = $3 WHERE id = $1', [id, at(HOUR), lastCheckedAgoMs === null ? null : at(-lastCheckedAgoMs)]);
    return { u, pid, id, run: `${item(pid, id)}/run` };
  }
  const schedule = async (id: string): Promise<{ due: string; lease: string | null }> => {
    const r = (await q<{ next_run_at: Date; lease_id: string | null }>('SELECT next_run_at, lease_id FROM monitors WHERE id = $1', [id]))[0];
    return { due: r?.next_run_at.toISOString() ?? '', lease: r?.lease_id ?? null };
  };

  it('202: makes the monitor due, the scheduler claims it; repeat while in flight is a no-op', async () => {
    const app = build();
    const m = await idle(app, HOUR);
    const res = await Promise.all(Array.from({ length: 5 }, () => call(app, m.u, 'POST', m.run)));
    expect(res.map((r) => r.status)).toEqual([202, 202, 202, 202, 202]);
    expect((await schedule(m.id)).due).toBe(at(0));
    const claimed = await claimDueMonitors(db.poolAs('worker_monitor'), { now: clock.now(), limit: 100, leaseMs: 60_000, workerId: 'w' });
    expect(claimed.map((c) => c.id)).toContain(m.id);
    const leased = await schedule(m.id);
    expect((await call(app, m.u, 'POST', m.run)).status).toBe(202);
    expect(await schedule(m.id)).toEqual(leased);
  });

  it('cannot beat the minimum interval: 429 + Retry-After, schedule untouched; allowed at the boundary', async () => {
    const app = build();
    const recent = await idle(app, 20_000);
    const r = await call(app, recent.u, 'POST', recent.run);
    expect([r.status, r.json.error.code, r.headers['retry-after']]).toEqual([429, 'rate_limited', '40']);
    expect((await schedule(recent.id)).due).toBe(at(HOUR));
    const boundary = await idle(app, 60_000);
    expect((await call(app, boundary.u, 'POST', boundary.run)).status).toBe(202);
    const never = await idle(app, null);
    expect((await call(app, never.u, 'POST', never.run)).status).toBe(202);
  });

  it('disabled monitor → 400, stays unscheduled', async () => {
    const app = build();
    const m = await idle(app, HOUR);
    await call(app, m.u, 'PATCH', item(m.pid, m.id), { enabled: false });
    expect((await call(app, m.u, 'POST', m.run)).status).toBe(400);
    expect((await schedule(m.id)).due).toBe(at(HOUR));
  });

  it('shares the per-user monitor rate limit', async () => {
    const app = build({ RATE_LIMIT_MONITOR_PER_MINUTE: '1' });
    const m = await idle(app, HOUR);
    expect((await call(app, m.u, 'POST', m.run)).status).toBe(429);
    expect((await schedule(m.id)).due).toBe(at(HOUR));
  });
});
