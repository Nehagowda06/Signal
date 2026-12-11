import { randomUUID } from 'node:crypto';
import { authenticateApiKey } from '@signal/db';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { routeTable } from '../src/authz';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321', MAX_PROJECTS_PER_USER: '3' };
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

function build(env: Record<string, string> = {}): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({ config: parseConfig({ ...baseEnv, ...env }), pool: db.poolAs('api'), logger, verifyToken, clock });
}

async function user(): Promise<{ id: string; headers: { authorization: string } }> {
  const id = randomUUID();
  return { id, headers: { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` } };
}

type U = Awaited<ReturnType<typeof user>>;
// Loose view of every JSON body these routes return (typed, no `any`).
interface Item {
  id: string;
  secret: string;
  label: string;
  prefix: string;
  environment: string;
  revokedAt: string | null;
  environments: { id: string; kind: string }[];
}
interface Json extends Item {
  items: Item[];
  error: { code: string; message: string; request_id: string };
}
async function call(app: App, u: U | undefined, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; json: Json; headers: Record<string, unknown> }> {
  const res = await app.inject({ method, url, ...(u ? { headers: u.headers } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
  const text = res.body;
  return { status: res.statusCode, json: (text ? JSON.parse(text) : null) as Json, headers: res.headers };
}
const mkProject = async (app: App, u: U, name = 'My app'): Promise<Json> => {
  const r = await call(app, u, 'POST', '/v1/projects', { name, workflow: 'supabase' });
  expect(r.status).toBe(201);
  return r.json;
};

describe('project lifecycle', () => {
  it('create → list → get → keys (secret once) → revoke → delete', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    expect(p.environments.map((e) => e.kind).sort()).toEqual(['live', 'test']);
    expect((await call(app, u, 'GET', '/v1/projects')).json.items.map((x: { id: string }) => x.id)).toEqual([p.id]);
    expect((await call(app, u, 'GET', `/v1/projects/${p.id}`)).json.id).toBe(p.id);

    const k = await call(app, u, 'POST', `/v1/projects/${p.id}/environments/test/keys`, { label: 'ci' });
    expect(k.status).toBe(201);
    expect(k.headers['cache-control']).toBe('no-store');
    expect(k.json.secret).toMatch(/^sig_test_[A-Za-z0-9_-]{43}$/);
    expect(k.json).toMatchObject({ label: 'ci', environment: 'test', prefix: k.json.secret.slice(0, 13) });

    // secret never comes back
    const list = await call(app, u, 'GET', `/v1/projects/${p.id}/environments/test/keys`);
    expect(JSON.stringify(list.json)).not.toContain(k.json.secret.slice(13));
    expect(Object.keys(list.json.items[0] ?? {}).sort()).toEqual(['createdAt', 'id', 'label', 'lastUsedAt', 'prefix', 'revokedAt']);
    expect(JSON.stringify((await call(app, u, 'GET', `/v1/projects/${p.id}`)).json)).not.toContain(k.json.secret.slice(13));
    expect(lines.join('')).not.toContain(k.json.secret.slice(13));

    expect(await authenticateApiKey(db.poolAs('api'), k.json.secret)).toMatchObject({ projectId: p.id, env: 'test' });
    expect((await call(app, u, 'DELETE', `/v1/projects/${p.id}/environments/test/keys/${k.json.id}`)).status).toBe(204);
    expect(await authenticateApiKey(db.poolAs('api'), k.json.secret)).toBeNull();

    expect((await call(app, u, 'DELETE', `/v1/projects/${p.id}`)).status).toBe(204);
    expect((await call(app, u, 'GET', `/v1/projects/${p.id}`)).status).toBe(404);
    expect((await call(app, u, 'GET', '/v1/projects')).json.items).toEqual([]);
  });

  it('quota: 4th project → 409 limit_reached; ≤2 active keys per env, revoke frees a slot', async () => {
    const app = build();
    const u = await user();
    for (let i = 0; i < 3; i++) await mkProject(app, u);
    const over = await call(app, u, 'POST', '/v1/projects', { name: 'x', workflow: 'custom' });
    expect([over.status, over.json.error.code]).toEqual([409, 'limit_reached']);

    const { items } = (await call(app, u, 'GET', '/v1/projects')).json;
    const url = `/v1/projects/${items[0]?.id ?? ''}/environments/live/keys`;
    const k1 = await call(app, u, 'POST', url, { label: 'a' });
    await call(app, u, 'POST', url, { label: 'b' });
    expect((await call(app, u, 'POST', url, { label: 'c' })).status).toBe(409);
    await call(app, u, 'DELETE', `${url}/${k1.json.id}`);
    expect((await call(app, u, 'POST', url, { label: 'c' })).status).toBe(201);
  });

  it('key creation rate-limited per user (429 + Retry-After)', async () => {
    const app = build({ RATE_LIMIT_KEY_CREATE_PER_MINUTE: '2' });
    const u = await user();
    const p = await mkProject(app, u);
    const url = `/v1/projects/${p.id}/environments/test/keys`;
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await call(app, u, 'POST', url, { label: 'k' })).status);
    expect(codes).toEqual([201, 201, 429]);
  });
});

describe('rename', () => {
  it('PATCH → 200 + persisted, trimmed, audited without the name; deleted project → 404', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    const url = `/v1/projects/${p.id}`;
    const r = await call(app, u, 'PATCH', url, { name: '  Renamed  ' });
    expect([r.status, r.json]).toEqual([200, { ...p, name: 'Renamed' }]);
    expect((await call(app, u, 'GET', url)).json).toEqual(r.json);
    const audit = (await db.admin.query("SELECT actor_user_id, target_id, to_jsonb(a)::text AS row FROM audit_log a WHERE project_id = $1 AND action = 'project.update'", [p.id])).rows;
    expect(audit).toMatchObject([{ actor_user_id: u.id, target_id: p.id }]);
    expect(JSON.stringify(audit)).not.toContain('Renamed');
    await call(app, u, 'DELETE', url);
    expect((await call(app, u, 'PATCH', url, { name: 'again' })).status).toBe(404);
  });

  it.each([
    ['empty', {}], ['blank name', { name: '   ' }], ['81 chars', { name: 'a'.repeat(81) }], ['control char', { name: 'a\u0000b' }],
    ['workflow', { name: 'a', workflow: 'custom' }], ['owner_id', { name: 'a', owner_id: randomUUID() }],
  ])('PATCH rejects %s → 400, unchanged', async (_n, payload) => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    const r = await call(app, u, 'PATCH', `/v1/projects/${p.id}`, payload);
    expect([r.status, r.json.error.code]).toEqual([400, 'invalid_request']);
    expect((await call(app, u, 'GET', `/v1/projects/${p.id}`)).json).toEqual(p);
  });
});

describe('input validation + mass assignment', () => {
  it.each([
    ['unknown field owner_id', { name: 'a', workflow: 'custom', owner_id: randomUUID() }],
    ['unknown field project_id', { name: 'a', workflow: 'custom', project_id: randomUUID() }],
    ['bad workflow', { name: 'a', workflow: 'nope' }],
    ['empty name', { name: '   ', workflow: 'custom' }],
    ['name 81 chars', { name: 'a'.repeat(81), workflow: 'custom' }],
    ['control char', { name: 'a\u0000b', workflow: 'custom' }],
    ['bidi override', { name: 'a‮b', workflow: 'custom' }],
    ['missing workflow', { name: 'a' }],
  ])('POST /v1/projects rejects %s', async (_n, payload) => {
    const app = build();
    const u = await user();
    const r = await call(app, u, 'POST', '/v1/projects', payload);
    expect([r.status, r.json.error.code]).toEqual([400, 'invalid_request']);
    expect((await call(app, u, 'GET', '/v1/projects')).json.items).toEqual([]);
  });

  it('boundary: name 80 ok; key body rejects environment_id/project_id; label 61 rejected', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u, 'a'.repeat(80));
    const url = `/v1/projects/${p.id}/environments/test/keys`;
    for (const bad of [{ label: 'x', environment_id: p.environments[0]?.id }, { label: 'x', project_id: randomUUID() }, { label: 'a'.repeat(61) }, {}]) {
      expect((await call(app, u, 'POST', url, bad)).status).toBe(400);
    }
    expect((await call(app, u, 'POST', url, { label: 'a'.repeat(60) })).status).toBe(201);
  });
});

describe('authorization (route-table driven)', () => {
  it('every route declares authz; app refuses to boot otherwise', async () => {
    const app = build();
    await app.ready();
    const table = routeTable(app);
    expect(table.length).toBeGreaterThan(8);
    expect(table.filter((r) => r.authz === undefined)).toEqual([]);
    // public = health + OUR token links + OUR inbound email webhook (each verifies its own credential; see alerts.test.ts)
    expect([...new Set(table.filter((r) => r.authz === 'public').map((r) => r.url))].sort()).toEqual([
      '/healthz', '/readyz', '/v1/alerts/mute', '/v1/alerts/verify', '/v1/webhooks/email',
    ]);

    const bad = build();
    bad.get('/oops', () => 'no authz');
    await expect(bad.ready()).rejects.toThrow(/without authz declaration: GET \/oops/);
  });

  it('every non-public route → 401 without a token', async () => {
    const app = build({ RATE_LIMIT_IP_PER_MINUTE: '1000' });
    await app.ready();
    const dummy = randomUUID();
    for (const r of routeTable(app).filter((x) => x.authz !== 'public' && x.method !== 'HEAD')) {
      const url = r.url.replace(':projectId', dummy).replace(':env', 'test').replace(':keyId', dummy);
      const res = await call(app, undefined, r.method as 'GET', url);
      expect([r.method, r.url, res.status]).toEqual([r.method, r.url, 401]);
    }
  });

  it('IDOR: user B on EVERY :projectId route of user A → 404, A untouched', async () => {
    const app = build({ RATE_LIMIT_IP_PER_MINUTE: '1000', RATE_LIMIT_USER_PER_MINUTE: '1000', RATE_LIMIT_KEY_CREATE_PER_MINUTE: '1000' });
    await app.ready();
    const [a, b] = [await user(), await user()];
    const p = await mkProject(app, a);
    const key = await call(app, a, 'POST', `/v1/projects/${p.id}/environments/test/keys`, { label: 'mine' });
    const routes = routeTable(app).filter((x) => x.authz === 'dashboard:project' && x.method !== 'HEAD');
    expect(routes.length).toBeGreaterThanOrEqual(5);
    for (const r of routes) {
      const url = r.url.replace(':projectId', p.id).replace(':env', 'test').replace(':keyId', key.json.id);
      const payload = r.method === 'POST' ? { label: 'evil' } : undefined;
      const res = await call(app, b, r.method as 'GET', url, payload);
      expect([r.method, r.url, res.status, res.json.error.code]).toEqual([r.method, r.url, 404, 'not_found']);
    }
    // B's attempts changed nothing; A's key and project still alive.
    expect((await call(app, a, 'GET', `/v1/projects/${p.id}`)).status).toBe(200);
    const list = (await call(app, a, 'GET', `/v1/projects/${p.id}/environments/test/keys`)).json.items;
    expect(list).toHaveLength(1);
    expect(list[0]?.revokedAt).toBeNull();
    // unknown id and not-owned id are indistinguishable
    const unknown = await call(app, b, 'GET', `/v1/projects/${randomUUID()}`);
    const foreign = await call(app, b, 'GET', `/v1/projects/${p.id}`);
    expect(unknown.json.error).toMatchObject({ code: foreign.json.error.code, message: foreign.json.error.message });
  });

  it("A's key id under B's own project → 404; malformed ids/env → 404", async () => {
    const app = build({ RATE_LIMIT_IP_PER_MINUTE: '1000' });
    const [a, b] = [await user(), await user()];
    const [pa, pb] = [await mkProject(app, a), await mkProject(app, b)];
    const key = await call(app, a, 'POST', `/v1/projects/${pa.id}/environments/test/keys`, { label: 'k' });
    expect((await call(app, b, 'DELETE', `/v1/projects/${pb.id}/environments/test/keys/${key.json.id}`)).status).toBe(404);
    expect((await call(app, b, 'GET', '/v1/projects/not-a-uuid')).status).toBe(404);
    expect((await call(app, b, 'GET', `/v1/projects/${pb.id}/environments/prod/keys`)).status).toBe(404);
    expect((await call(app, a, 'GET', `/v1/projects/${pa.id}/environments/test/keys`)).json.items[0]?.revokedAt).toBeNull();
  });
});

describe('audit', () => {
  it('key create/revoke and project delete are audited with actor + project', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    const k = await call(app, u, 'POST', `/v1/projects/${p.id}/environments/test/keys`, { label: 'k' });
    await call(app, u, 'DELETE', `/v1/projects/${p.id}/environments/test/keys/${k.json.id}`);
    await call(app, u, 'DELETE', `/v1/projects/${p.id}`);
    const r = await db.admin.query<{ action: string }>('SELECT action FROM audit_log WHERE project_id = $1 AND actor_user_id = $2 ORDER BY id', [p.id, u.id]);
    expect(r.rows.map((x) => x.action)).toEqual(['api_key.create', 'api_key.revoke', 'project.delete']);
  });
});

describe('own audit log (GET /v1/me/audit-log)', () => {
  interface Entry { id: string; action: string; projectId: string | null }
  interface Page { items: Entry[]; nextCursor: string | null }
  const read = async (app: App, u: U, query = ''): Promise<{ status: number; page: Page }> => {
    const r = await call(app, u, 'GET', `/v1/me/audit-log${query}`);
    return { status: r.status, page: r.json as unknown as Page };
  };

  it('own actions, newest first, shaped output (no actor id)', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    await call(app, u, 'PATCH', `/v1/projects/${p.id}`, { name: 'x' });
    const { status, page } = await read(app, u);
    expect(status).toBe(200);
    expect(page.items.map((e) => e.action)).toEqual(['project.update', 'user.first_seen']);
    expect(page.items[0]?.projectId).toBe(p.id);
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual(['action', 'createdAt', 'id', 'projectId', 'requestId', 'targetId']);
    expect(page.nextCursor).toBeNull();
  });

  it("another user's actions never appear, not even through their cursor", async () => {
    const app = build();
    const [a, b] = [await user(), await user()];
    const pa = await mkProject(app, a);
    for (let i = 0; i < 3; i++) await call(app, a, 'PATCH', `/v1/projects/${pa.id}`, { name: `n${i}` });
    const cursorOfA = (await read(app, a, '?limit=1')).page.nextCursor;
    const own = (await read(app, b)).page.items;
    expect(own.map((e) => [e.action, e.projectId])).toEqual([['user.first_seen', null]]);
    for (const e of (await read(app, b, `?cursor=${cursorOfA}`)).page.items) expect(e.projectId).not.toBe(pa.id);
  });

  it('keyset pages: every row once, in order, stable under new rows', async () => {
    const app = build();
    const u = await user();
    const p = await mkProject(app, u);
    const rename = (name: string) => call(app, u, 'PATCH', `/v1/projects/${p.id}`, { name });
    for (let i = 0; i < 4; i++) await rename(`n${i}`);
    const all = (await read(app, u, '?limit=100')).page.items.map((e) => e.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { page }: { page: Page } = await read(app, u, `?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`);
      seen.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor;
      await rename('while paging');
    } while (cursor !== null);
    expect(seen).toEqual(all);
  });

  it.each([
    ['limit 0', '?limit=0'], ['limit 101', '?limit=101'], ['unknown param', '?actor=x'], ['garbage cursor', '?cursor=zzzz'],
    ['non-numeric cursor', `?cursor=${Buffer.from("1 OR 1=1").toString('base64url')}`], ['bigint overflow', `?cursor=${Buffer.from('9'.repeat(19)).toString('base64url')}`],
  ])('%s → 400', async (_n, query) => {
    const app = build();
    expect((await read(app, await user(), query)).status).toBe(400);
  });
});
