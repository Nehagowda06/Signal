import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// P2.4 dashboard API of expected-step rules: validation (strict bodies), ownership (404), quota, rate limit, per-environment lists.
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
interface Json { id: string; items: Record<string, unknown>[]; error: { code: string }; [k: string]: unknown }
async function call(app: App, u: U | undefined, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, ...(u ? { headers: u.headers } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null) as Json };
}
const project = async (app: App, u: U): Promise<string> => (await call(app, u, 'POST', '/v1/projects', { name: 'App', workflow: 'supabase' })).json.id;
const coll = (pid: string, env = 'test'): string => `/v1/projects/${pid}/environments/${env}/step-rules`;
const good = { provider: 'stripe', eventType: 'checkout.session.completed', steps: ['apply_payment'] };

describe('step rules API', () => {
  it('create → list → replace → delete; the answer has no project or environment ids; test and live never mix', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const a = await call(app, u, 'POST', coll(pid), good);
    expect(a.status).toBe(200);
    expect(a.json).toMatchObject({ env: 'test', provider: 'stripe', eventType: 'checkout.session.completed', steps: ['apply_payment'], anyOf: [], enabled: true, source: 'user' });
    expect(Object.keys(a.json)).not.toEqual(expect.arrayContaining(['projectId', 'project_id', 'environmentId']));
    const b = await call(app, u, 'POST', coll(pid), { ...good, steps: ['apply_payment', 'apply_payment', 'record'], enabled: false });
    expect(b.json).toMatchObject({ id: a.json.id, steps: ['apply_payment', 'record'], enabled: false }); // a repeat adds nothing
    expect((await call(app, u, 'GET', coll(pid))).json.items).toHaveLength(1);
    expect((await call(app, u, 'GET', coll(pid, 'live'))).json.items).toHaveLength(0);
    expect((await call(app, u, 'DELETE', `/v1/projects/${pid}/step-rules/${a.json.id}`)).status).toBe(204);
    expect((await call(app, u, 'GET', coll(pid))).json.items).toHaveLength(0);
    expect((await call(app, u, 'DELETE', `/v1/projects/${pid}/step-rules/${a.json.id}`)).status).toBe(404);
  });

  it.each([
    ['unknown field (mass assignment: source, project, id, env)', { ...good, source: 'auto', projectId: randomUUID(), id: randomUUID(), environmentId: randomUUID() }],
    ['nothing required', { provider: 'stripe', eventType: 'invoice.paid' }],
    ['empty lists', { provider: 'stripe', eventType: 'invoice.paid', steps: [], anyOf: [] }],
    ['bad provider', { ...good, provider: 'paypal' }],
    ['bad event type (space)', { ...good, eventType: 'a b' }],
    ['wildcard not at the end', { ...good, eventType: 'a.*.b' }],
    ['bare wildcard', { ...good, eventType: '*' }],
    ['step name with upper case', { ...good, steps: ['ApplyPayment'] }],
    ['step name over 64 characters', { ...good, steps: ['x'.repeat(65)] }],
    ['11 steps', { ...good, steps: Array.from({ length: 11 }, (_, i) => `s${i}`) }],
    ['steps is not a list', { ...good, steps: 'apply_payment' }],
    ['enabled is not a boolean', { ...good, enabled: 'yes' }],
  ])('rejects: %s → 400 invalid_request, nothing stored', async (_name, payload) => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    const r = await call(app, u, 'POST', coll(pid), payload);
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('invalid_request');
    expect((await call(app, u, 'GET', coll(pid))).json.items).toHaveLength(0);
  });

  it('accepts a family and any_of-only rules', async () => {
    const app = build();
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'POST', coll(pid), { provider: 'stripe', eventType: 'customer.subscription.*', steps: ['sync_subscription'] })).status).toBe(200);
    expect((await call(app, u, 'POST', coll(pid), { provider: 'stripe', eventType: 'invoice.paid', anyOf: ['grant_access', 'no_action'] })).json).toMatchObject({ steps: [], anyOf: ['grant_access', 'no_action'] });
  });

  it('another user gets 404 on list, create and delete; no session → 401; bad ids and environments → 404', async () => {
    const app = build();
    const owner = await user();
    const other = await user();
    const pid = await project(app, owner);
    const rule = await call(app, owner, 'POST', coll(pid), good);
    expect((await call(app, other, 'GET', coll(pid))).status).toBe(404);
    expect((await call(app, other, 'POST', coll(pid), good)).status).toBe(404);
    expect((await call(app, other, 'DELETE', `/v1/projects/${pid}/step-rules/${rule.json.id}`)).status).toBe(404);
    expect((await call(app, undefined, 'GET', coll(pid))).status).toBe(401);
    expect((await call(app, undefined, 'POST', coll(pid), good)).status).toBe(401);
    expect((await call(app, owner, 'GET', coll(pid, 'staging'))).status).toBe(404);
    expect((await call(app, owner, 'DELETE', `/v1/projects/${pid}/step-rules/not-a-uuid`)).status).toBe(404);
    expect((await call(app, owner, 'GET', coll(pid))).json.items).toHaveLength(1); // nothing the other user did changed it
  });

  it('an API key can not reach the dashboard API', async () => {
    const app = build();
    const r = await app.inject({ method: 'GET', url: coll(randomUUID()), headers: { authorization: `Bearer sig_test_${'A'.repeat(43)}` } });
    expect(r.statusCode).toBe(401);
  });

  it('per-environment limit of 50 rules → 409; replacing an existing rule at the limit still works', async () => {
    const app = build({ RATE_LIMIT_STEP_RULE_PER_MINUTE: '1000' });
    const u = await user();
    const pid = await project(app, u);
    for (let i = 0; i < 50; i++) await call(app, u, 'POST', coll(pid), { provider: 'stripe', eventType: `t.n${i}`, steps: ['s'] });
    const over = await call(app, u, 'POST', coll(pid), { provider: 'stripe', eventType: 't.over', steps: ['s'] });
    expect(over.status).toBe(409);
    expect(over.json.error.code).toBe('limit_reached');
    expect((await call(app, u, 'POST', coll(pid), { provider: 'stripe', eventType: 't.n7', steps: ['changed'] })).status).toBe(200);
    expect((await call(app, u, 'POST', coll(pid, 'live'), { provider: 'stripe', eventType: 't.other', steps: ['s'] })).status).toBe(200); // the limit is per environment
  }, 60_000);

  it('writes are rate limited per user (reads are not)', async () => {
    const app = build({ RATE_LIMIT_STEP_RULE_PER_MINUTE: '2' });
    const u = await user();
    const pid = await project(app, u);
    expect((await call(app, u, 'POST', coll(pid), good)).status).toBe(200);
    expect((await call(app, u, 'POST', coll(pid), good)).status).toBe(200);
    const third = await call(app, u, 'POST', coll(pid), good);
    expect(third.status).toBe(429);
    expect((await call(app, u, 'GET', coll(pid))).status).toBe(200);
  });
});
