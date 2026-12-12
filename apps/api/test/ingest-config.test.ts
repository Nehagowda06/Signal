import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P2.5 `config` ingest record over HTTP: allowlist validation, names only, key decides project + environment.
const baseEnv = {
  APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321',
  RATE_LIMIT_IP_PER_MINUTE: '10000', RATE_LIMIT_USER_PER_MINUTE: '10000', RATE_LIMIT_PUBLIC_PER_MINUTE: '10000', RATE_LIMIT_INGEST_KEY_PER_MINUTE: '10000', RATE_LIMIT_INGEST_IP_PER_MINUTE: '10000',
};
const lines: string[] = [];
const logger = createLogger({ level: 'info', name: 'test', destination: { write: (s: string) => void lines.push(s) } });
let db: TestDatabase;
let keys: Keys;
const clock = new FakeClock('2026-06-01T12:00:00Z');
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
}, 120_000);
afterAll(async () => {
  await db.drop();
});

function build(): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({ config: parseConfig(baseEnv), pool: db.poolAs('api'), logger, verifyToken, clock });
}
interface Json { id: string; secret: string; accepted: number; rejected: number; results: { index: number; status: string; code?: string }[]; error: { code: string } }
async function call(app: App, method: 'GET' | 'POST', url: string, headers: Record<string, string>, payload?: unknown) {
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.body ? JSON.parse(res.body) : null) as Json };
}
async function tenant(app: App, env: 'test' | 'live' = 'test'): Promise<{ projectId: string; key: { authorization: string } }> {
  const id = randomUUID();
  const jwt = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
  const p = await call(app, 'POST', '/v1/projects', jwt, { name: 'app', workflow: 'supabase' });
  const k = await call(app, 'POST', `/v1/projects/${p.json.id}/environments/${env}/keys`, jwt, { label: 'k' });
  return { projectId: p.json.id, key: { authorization: `Bearer ${k.json.secret}` } };
}
const rows = async (projectId: string) => (await db.admin.query<{ name: string; present: boolean; env: string }>(
  'SELECT r.name, r.present, e.kind AS env FROM config_reports r JOIN environments e ON e.id = r.environment_id WHERE r.project_id = $1 ORDER BY r.name', [projectId])).rows;
const cfg = (checked: unknown, missing: unknown, extra: Record<string, unknown> = {}) => ({ kind: 'config', sdk_instance: randomUUID(), checked, missing, ...extra });
const post = (app: App, t: { key: { authorization: string } }, records: unknown[]) => call(app, 'POST', '/v1/ingest', t.key, { records });

describe('config record', () => {
  it('accepted → 202; stored as names + present flag, in the environment of the KEY', async () => {
    const app = build();
    const t = await tenant(app, 'live');
    const r = await post(app, t, [cfg(['STRIPE_SECRET_KEY', 'WEBHOOK_SECRET'], ['WEBHOOK_SECRET'])]);
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ accepted: 1, rejected: 0 });
    expect(await rows(t.projectId)).toEqual([{ name: 'STRIPE_SECRET_KEY', present: true, env: 'live' }, { name: 'WEBHOOK_SECRET', present: false, env: 'live' }]);
  });

  it('values can not ride along: unknown fields are stripped (counted), never stored or logged', async () => {
    const app = build();
    const t = await tenant(app);
    const CANARY = 'canary-env-value-0001';
    const r = await post(app, t, [cfg(['A_KEY'], [], { values: { A_KEY: CANARY }, project_id: randomUUID(), environment: 'live' })]);
    expect(r.status).toBe(202);
    const dump = JSON.stringify((await db.admin.query('SELECT * FROM config_reports WHERE project_id = $1', [t.projectId])).rows) + lines.join('');
    expect(dump).not.toContain(CANARY);
    expect((await rows(t.projectId)).map((x) => x.env)).toEqual(['test']); // the body could not move it to live
    expect((await db.admin.query<{ stripped_fields: number }>('SELECT stripped_fields FROM daily_usage WHERE project_id = $1', [t.projectId])).rows[0]?.stripped_fields).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ['a missing name that was not checked', cfg(['A_KEY'], ['B_KEY'])],
    ['no names checked', cfg([], [])],
    ['name with a space', cfg(['A KEY'], [])],
    ['name starting with a digit', cfg(['1KEY'], [])],
    ['name over 100 characters', cfg(['A'.repeat(101)], [])],
    ['51 names', cfg(Array.from({ length: 51 }, (_, i) => `V_${i}`), [])],
    ['names that are not strings', cfg([1, null], [])],
    ['checked is not a list', cfg('A_KEY', [])],
    ['no sdk_instance', { kind: 'config', checked: ['A_KEY'], missing: [] }],
    ['an instance id that is not a uuid', { kind: 'config', sdk_instance: 'x', checked: ['A_KEY'], missing: [] }],
  ])('refuses %s: that record is rejected, nothing stored', async (_name, record) => {
    const app = build();
    const t = await tenant(app);
    const r = await post(app, t, [record]);
    expect(r.status).toBe(422);
    expect(r.json.results).toEqual([{ index: 0, status: 'rejected', code: 'invalid_record' }]);
    expect(await rows(t.projectId)).toEqual([]);
  });

  it('one bad record does not sink the batch', async () => {
    const app = build();
    const t = await tenant(app);
    const r = await post(app, t, [cfg(['A KEY'], []), cfg(['B_KEY'], ['B_KEY'])]);
    expect(r.status).toBe(202);
    expect(r.json.results.map((x) => x.status)).toEqual(['rejected', 'accepted']);
    expect(await rows(t.projectId)).toEqual([{ name: 'B_KEY', present: false, env: 'test' }]);
  });

  it('no key / a session token instead of a key → 401, nothing stored; one project\'s key never writes another project\'s rows', async () => {
    const app = build();
    const a = await tenant(app);
    const b = await tenant(app);
    expect((await call(app, 'POST', '/v1/ingest', {}, { records: [cfg(['A_KEY'], [])] })).status).toBe(401);
    expect((await call(app, 'POST', '/v1/ingest', { authorization: 'Bearer sig_test_' + 'A'.repeat(43) }, { records: [cfg(['A_KEY'], [])] })).status).toBe(401);
    await post(app, a, [cfg(['A_ONLY'], ['A_ONLY'])]);
    expect(await rows(b.projectId)).toEqual([]);
    expect((await rows(a.projectId)).map((x) => x.name)).toEqual(['A_ONLY']);
  });
});
