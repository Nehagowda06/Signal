import { createHmac, randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig, signMuteToken, signVerifyToken } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { paths } from '../openapi/document';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

// Every documented operation is called for real and its response parsed with the schema the spec is built from.
const SECRET = 'a-very-long-alert-token-secret-0123456789';
const WH_KEY = Buffer.from('webhook-signing-key-0123456789').toString('base64');
const env = {
  APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321',
  ALERT_TOKEN_SECRET: SECRET, EMAIL_WEBHOOK_SECRET: `whsec_${WH_KEY}`,
};
const clock = new FakeClock('2026-06-01T12:00:00Z');
let db: TestDatabase;
let keys: Keys;
let app: App;
beforeAll(async () => {
  [db, keys] = await Promise.all([createTestDatabase(), makeKeys()]);
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  app = buildApp({ config: parseConfig(env), pool: db.poolAs('api'), logger: createLogger({ level: 'silent', name: 'test' }), verifyToken, clock });
});
afterAll(async () => {
  await app.close();
  await db.drop();
});

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Declared {
  content?: Record<string, { schema: z.ZodType }>;
}
const documented = paths as unknown as Record<string, Partial<Record<Method, { responses: Record<string, Declared> }>>>;
const succeeded = new Set<string>();

interface Options {
  headers?: Record<string, string>;
  params?: Record<string, string>;
  query?: string;
  payload?: unknown;
}
async function hit(method: Method, path: string, status: number, o: Options = {}): Promise<Record<string, unknown>> {
  const url = path.replace(/\{(\w+)\}/g, (_m, k: string) => o.params?.[k] ?? `missing-${k}`) + (o.query === undefined ? '' : `?${o.query}`);
  const res = await app.inject({
    method: method.toUpperCase() as 'GET', url, headers: o.headers ?? {},
    ...(o.payload === undefined ? {} : { payload: o.payload as object }),
  });
  expect(res.statusCode, `${method} ${path}: ${res.body}`).toBe(status);
  const declared = documented[path]?.[method]?.responses[String(status)];
  expect(declared, `${method} ${path} returned undocumented ${String(status)}`).toBeDefined();
  if (status < 300) succeeded.add(`${method} ${path}`);
  const content = declared?.content;
  if (content?.['application/json']) {
    const body = res.json<Record<string, unknown>>();
    content['application/json'].schema.parse(body);
    return body;
  }
  if (content?.['text/html']) expect(res.headers['content-type']).toContain('text/html');
  else expect(res.body).toBe('');
  return {};
}
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

describe('responses match the documented schemas', () => {
  it('every operation succeeds once, plus error replies', async () => {
    const claims = { sub: randomUUID(), email: 'owner@example.com' };
    const auth = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims })}` };
    const as = (o: Omit<Options, 'headers'> = {}): Options => ({ headers: auth, ...o });

    await hit('get', '/v1/me', 200, as());
    await hit('get', '/v1/me', 401);

    // projects + keys
    const project = await hit('post', '/v1/projects', 201, as({ payload: { name: 'App', workflow: 'custom' } }));
    const projectId = project.id as string;
    await hit('post', '/v1/projects', 400, as({ payload: { name: 'App' } }));
    await hit('get', '/v1/projects', 200, as());
    const inProject = { projectId };
    const inEnv = { projectId, env: 'test' };
    await hit('get', '/v1/projects/{projectId}', 200, as({ params: inProject }));
    await hit('get', '/v1/projects/{projectId}', 404, as({ params: { projectId: randomUUID() } }));
    await hit('patch', '/v1/projects/{projectId}', 200, as({ params: inProject, payload: { name: 'Renamed' } }));
    const audit = await hit('get', '/v1/me/audit-log', 200, as());
    expect((audit.items as unknown[]).length).toBeGreaterThan(0);
    const key = await hit('post', '/v1/projects/{projectId}/environments/{env}/keys', 201, as({ params: inEnv, payload: { label: 'sdk' } }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/keys', 200, as({ params: inEnv }));

    // ingest
    const bearer = { authorization: `Bearer ${key.secret as string}` };
    await hit('post', '/v1/ping', 200, { headers: bearer });
    await hit('post', '/v1/ping', 401);
    const deliveryId = randomUUID();
    const base = { delivery_id: deliveryId, provider: 'stripe' };
    const records = [
      { kind: 'start', ...base, sdk: { version: '1.0.0', runtime: 'node', instance: randomUUID() }, release: 'v1' },
      { kind: 'verified', ...base, event_id: 'evt_1', event_type: 'invoice.paid', livemode: false },
      { kind: 'call', ...base, seq: 0, method: 'POST', host: 'api.example.com', status: 200, ms: 5, timeout_set: true, outcome: 'ok' },
      { kind: 'finish', ...base, outcome: 'failed', signature: 'valid', duration_ms: 10, steps: [{ name: 'db', ok: false, ms: 3 }] },
      { kind: 'nope' },
    ];
    await hit('post', '/v1/ingest', 202, { headers: bearer, payload: { records } });
    await hit('post', '/v1/ingest', 422, { headers: bearer, payload: { records: [{ kind: 'nope' }] } });
    await hit('post', '/v1/ingest', 400, { headers: bearer, payload: {} });

    // dashboard (incident and check rows written directly: their producers live in the worker)
    const envId = (await q<{ id: string }>("SELECT id FROM environments WHERE project_id = $1 AND kind = 'test'", [projectId]))[0]?.id;
    const incidentId = (await q<{ id: string }>(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, status, occurrence_count, first_seen_at, last_seen_at, last_evidence)
       VALUES ($1, $2, 'failed', 's', 'high', 'evidence', 'high', 'open', 1, $3, $3, '{"provider":"stripe","error_class":"Error"}') RETURNING id`,
      [projectId, envId, clock.now().toISOString()],
    ))[0]?.id ?? '';
    await q(
      `INSERT INTO incident_links (project_id, environment_id, incident_id, kind, link_key, provider, event_id, delivery_id)
       VALUES ($1, $2, $3, 'failed', 'k', 'stripe', 'evt_1', $4)`,
      [projectId, envId, incidentId, deliveryId],
    );
    const byIncident = { projectId, incidentId };
    await hit('get', '/v1/projects/{projectId}/alerts/undelivered', 200, as({ params: inProject }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/overview', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/setup', 200, as({ params: inEnv }));
    await hit('post', '/v1/projects/{projectId}/environments/{env}/readiness', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/readiness', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/function-settings', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/deliveries', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/deliveries', 400, as({ params: inEnv, query: 'nope=1' }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/deliveries/{deliveryId}', 200, as({ params: { ...inEnv, deliveryId } }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/incidents', 200, as({ params: inEnv }));
    await hit('get', '/v1/projects/{projectId}/incidents/{incidentId}', 200, as({ params: byIncident }));
    await hit('get', '/v1/projects/{projectId}/incidents/{incidentId}/fix-prompt', 200, as({ params: byIncident, query: 'builder=lovable' }));
    await hit('post', '/v1/projects/{projectId}/incidents/{incidentId}/acknowledge', 200, as({ params: byIncident }));
    await hit('post', '/v1/projects/{projectId}/incidents/{incidentId}/resolve', 200, as({ params: byIncident }));

    // monitors
    const monitorColl = '/v1/projects/{projectId}/environments/{env}/monitors';
    const monitorItem = '/v1/projects/{projectId}/monitors/{monitorId}';
    const payload = { name: 'Health', url: 'https://api.example.com/health', assertions: [{ path: 'ok', op: 'eq', value: true }] };
    const monitor = await hit('post', monitorColl, 201, as({ params: inEnv, payload }));
    const byMonitor = { projectId, monitorId: monitor.id as string };
    await hit('get', monitorColl, 200, as({ params: inEnv }));
    await hit('get', monitorItem, 200, as({ params: byMonitor }));
    await hit('post', `${monitorItem}/run`, 202, as({ params: byMonitor }));
    await hit('patch', monitorItem, 200, as({ params: byMonitor, payload: { enabled: false } }));
    await q(
      `INSERT INTO monitor_checks (id, project_id, environment_id, monitor_id, checked_at, class, status, ms, error_code, bytes, assertions, transition)
       SELECT gen_random_uuid(), project_id, environment_id, id, now(), 'fail', 200, 12, 'assertion_failed', 5, '[{"i":0,"ok":false,"actual":"false"}]', 'down' FROM monitors WHERE id = $1`,
      [byMonitor.monitorId],
    );
    const checks = await hit('get', `${monitorItem}/checks`, 200, as({ params: byMonitor }));
    expect(checks.items).toHaveLength(1);
    await hit('delete', monitorItem, 204, as({ params: byMonitor }));

    await hit('get', '/v1/projects/{projectId}/environments/{env}/routes', 200, as({ params: inEnv }));

    // declared sign-in redirects (P3.7)
    const oauth = '/v1/projects/{projectId}/environments/{env}/oauth-config';
    await hit('put', oauth, 200, as({ params: inEnv, payload: { appOrigin: 'https://a.example.com', redirectUris: ['https://a.example.com/cb'] } }));
    await hit('get', oauth, 200, as({ params: inEnv }));
    await hit('delete', oauth, 204, as({ params: inEnv }));

    // step rules (P2.4)
    const ruleColl = '/v1/projects/{projectId}/environments/{env}/step-rules';
    const rule = await hit('post', ruleColl, 200, as({ params: inEnv, payload: { provider: 'stripe', eventType: 'invoice.paid', steps: ['apply_payment'] } }));
    await hit('post', ruleColl, 400, as({ params: inEnv, payload: { provider: 'stripe', eventType: 'invoice.paid' } })); // nothing required
    expect((await hit('get', ruleColl, 200, as({ params: inEnv }))).items).toHaveLength(1);
    await hit('delete', '/v1/projects/{projectId}/step-rules/{ruleId}', 204, as({ params: { projectId, ruleId: rule.id as string } }));

    // diagnosis + endpoint check (P2.6)
    const diagnosis = '/v1/projects/{projectId}/environments/{env}/diagnosis';
    const diag = await hit('get', diagnosis, 200, as({ params: inEnv }));
    expect(typeof diag.scenario).toBe('string'); // which scenario depends on what earlier steps ingested; the shape is the point here
    await hit('put', `${diagnosis}/probe`, 400, as({ params: inEnv, payload: { url: 'http://127.0.0.1/x' } }));
    await hit('put', `${diagnosis}/probe`, 200, as({ params: inEnv, payload: { url: 'https://abc.example.com/functions/v1/hook' } }));
    await hit('get', diagnosis, 200, as({ params: inEnv }));
    await hit('post', `${diagnosis}/probe/run`, 202, as({ params: inEnv }));
    await hit('delete', `${diagnosis}/probe`, 204, as({ params: inEnv }));
    await hit('delete', `${diagnosis}/probe`, 404, as({ params: inEnv }));

    // alerts: dashboard side
    const recipients = '/v1/projects/{projectId}/alert-recipients';
    const testAlert = '/v1/projects/{projectId}/environments/{env}/alerts/test';
    await hit('post', testAlert, 400, as({ params: inEnv })); // no verified recipient yet
    const recipient = await hit('post', recipients, 201, as({ params: inProject, payload: { email: 'a@example.com' } }));
    const recipientId = recipient.id as string;
    const byRecipient = { projectId, recipientId };
    await hit('post', recipients, 200, as({ params: inProject, payload: { email: 'a@example.com' } }));
    await hit('get', recipients, 200, as({ params: inProject }));
    await hit('post', `${recipients}/{recipientId}/resend`, 202, as({ params: byRecipient }));
    await hit('get', '/v1/projects/{projectId}/environments/{env}/alert-rules', 200, as({ params: inEnv }));
    await hit('put', '/v1/projects/{projectId}/environments/{env}/alert-rules/{kind}', 200, as({ params: { ...inEnv, kind: 'failed' }, payload: { enabled: true } }));

    // alerts: public links + provider webhook
    const nonce = (await q<{ verify_nonce: string }>('SELECT verify_nonce FROM alert_recipients WHERE id = $1', [recipientId]))[0]?.verify_nonce ?? '';
    const verify = `token=${await signVerifyToken(SECRET, recipientId, nonce)}`;
    await hit('get', '/v1/alerts/verify', 200, { query: verify });
    await hit('post', '/v1/alerts/verify', 200, { query: verify });
    await hit('post', '/v1/alerts/verify', 400, { query: verify }); // single use
    await hit('post', testAlert, 202, as({ params: inEnv }));
    const mute = `token=${await signMuteToken(SECRET, recipientId)}`;
    await hit('get', '/v1/alerts/mute', 200, { query: mute });
    await hit('post', '/v1/alerts/mute', 200, { query: mute });
    const webhook = (type: string): Options => {
      const raw = JSON.stringify({ type, data: { to: ['a@example.com'], bounce: { type: 'permanent' } } });
      const id = `msg_${randomUUID()}`;
      const ts = String(Math.floor(clock.now().getTime() / 1000));
      const signature = createHmac('sha256', Buffer.from(WH_KEY, 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
      return { headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${signature}` }, payload: raw };
    };
    await hit('post', '/v1/webhooks/email', 200, webhook('email.delivered'));
    await hit('post', '/v1/webhooks/email', 200, webhook('email.bounced'));
    await hit('post', '/v1/webhooks/email', 401, { payload: {} });

    // destructive last
    await hit('delete', `${recipients}/{recipientId}`, 204, as({ params: byRecipient }));
    await hit('delete', '/v1/projects/{projectId}/environments/{env}/keys/{keyId}', 204, as({ params: { ...inEnv, keyId: key.id as string } }));
    await hit('delete', '/v1/projects/{projectId}', 204, as({ params: inProject }));
    await hit('delete', '/v1/me', 202, as({}));

    const all = Object.entries(documented).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path}`));
    expect([...succeeded].sort()).toEqual(all.sort());
  });
});
