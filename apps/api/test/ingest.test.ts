import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';
import { routeTable } from '../src/authz';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign, type Keys } from './jwt-helpers';

const baseEnv = { APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' };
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

function build(env: Record<string, string> = {}, pool = db.poolAs('api')): App {
  const verifyToken = createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 30, clock, keys: keys.resolver });
  return buildApp({ config: parseConfig({ ...baseEnv, ...env }), pool, logger, verifyToken, clock });
}

interface Json {
  id: string;
  secret: string;
  accepted: number;
  rejected: number;
  ok: boolean;
  environment: string;
  results: { index: number; status: string; code?: string }[];
  error: { code: string; message: string; request_id: string };
}
interface Res {
  status: number;
  json: Json;
  headers: Record<string, unknown>;
  body: string;
}
async function call(app: App, method: 'GET' | 'POST' | 'DELETE', url: string, headers: Record<string, string>, payload?: unknown): Promise<Res> {
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: (res.body ? JSON.parse(res.body) : null) as Json, headers: res.headers, body: res.body };
}

interface Tenant {
  projectId: string;
  jwt: { authorization: string };
  key: { authorization: string };
  secret: string;
  keyId: string;
}
async function tenant(app: App, env: 'test' | 'live' = 'test'): Promise<Tenant> {
  const id = randomUUID();
  const jwt = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: id, email: `${id.slice(0, 8)}@example.com` } })}` };
  const p = await call(app, 'POST', '/v1/projects', jwt, { name: 'app', workflow: 'supabase' });
  expect(p.status).toBe(201);
  const k = await call(app, 'POST', `/v1/projects/${p.json.id}/environments/${env}/keys`, jwt, { label: 'k' });
  expect(k.status).toBe(201);
  return { projectId: p.json.id, jwt, key: { authorization: `Bearer ${k.json.secret}` }, secret: k.json.secret, keyId: (k.json as unknown as { id: string }).id };
}

const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.admin.query<T>(sql, params)).rows;
const count = async (table: string, t: Tenant): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*) n FROM ${table} WHERE project_id = $1`, [t.projectId]))[0]?.n);

const rec = (d: string, e = 'evt_1') => [
  { kind: 'start', delivery_id: d, provider: 'stripe' },
  { kind: 'verified', delivery_id: d, provider: 'stripe', event_id: e, event_type: 'invoice.paid', livemode: false },
  { kind: 'finish', delivery_id: d, provider: 'stripe', outcome: 'processed', http_status_returned: 200, duration_ms: 10 },
];

describe('authz', () => {
  it('every route declares authz; ingest routes are scope "ingest"', async () => {
    const app = build();
    await app.ready();
    const t = routeTable(app);
    expect(t.filter((r) => r.authz === undefined)).toEqual([]);
    const ingest = t.filter((r) => r.url === '/v1/ingest' || r.url === '/v1/ping');
    expect(ingest).toHaveLength(2);
    expect(ingest.every((r) => r.authz === 'ingest')).toBe(true);
  });

  it('401 identical for missing / malformed / unknown / revoked / JWT / wrong scheme (no oracle)', async () => {
    const app = build();
    const t = await tenant(app);
    const t2 = await tenant(app);
    await call(app, 'DELETE', `/v1/projects/${t2.projectId}/environments/test/keys/${t2.keyId}`, t2.jwt);
    const bodies = new Set<string>();
    for (const h of [
      {}, { authorization: 'Bearer' }, { authorization: 'Basic abc' }, { authorization: 'Bearer sig_test_short' },
      { authorization: `Bearer sig_test_${'A'.repeat(43)}` }, t2.key, t.jwt, { authorization: `Bearer ${t.secret}x` }, { authorization: `Bearer ${'a'.repeat(9000)}` },
    ]) {
      const r = await call(app, 'POST', '/v1/ping', h, {});
      expect(r.status).toBe(401);
      bodies.add(JSON.stringify({ ...r.json, error: { ...r.json.error, request_id: '' } }));
    }
    expect(bodies.size).toBe(1);
  });

  it('API key never works on the dashboard API; JWT never works on ingest', async () => {
    const app = build();
    const t = await tenant(app);
    expect((await call(app, 'GET', '/v1/me', t.key)).status).toBe(401);
    expect((await call(app, 'GET', '/v1/projects', t.key)).status).toBe(401);
    expect((await call(app, 'POST', '/v1/ingest', t.jwt, { records: rec(randomUUID()) })).status).toBe(401);
  });

  it('revoke is instant for ingest', async () => {
    const app = build();
    const t = await tenant(app);
    expect((await call(app, 'POST', '/v1/ping', t.key, {})).json).toMatchObject({ ok: true, environment: 'test' });
    await call(app, 'DELETE', `/v1/projects/${t.projectId}/environments/test/keys/${t.keyId}`, t.jwt);
    expect((await call(app, 'POST', '/v1/ping', t.key, {})).status).toBe(401);
  });
});

describe('POST /v1/ingest', () => {
  it('202 only after commit: rows, job and usage exist when the response arrives', async () => {
    const app = build();
    const t = await tenant(app);
    const d = randomUUID();
    const r = await call(app, 'POST', '/v1/ingest', t.key, { records: rec(d) });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ accepted: 3, rejected: 0 });
    expect(await count('deliveries', t)).toBe(1);
    expect(await count('events', t)).toBe(1);
    expect(await count('jobs', t)).toBe(1);
  });

  it('identity from key only: payload project_id/environment_id are stripped, counted, ignored (I1/I2)', async () => {
    const app = build();
    const [a, b] = [await tenant(app), await tenant(app)];
    const d = randomUUID();
    const r = await call(app, 'POST', '/v1/ingest', a.key, { records: [{ kind: 'start', delivery_id: d, provider: 'stripe', project_id: b.projectId, environment_id: randomUUID(), owner: 'x' }] });
    expect(r.status).toBe(202);
    expect(await count('deliveries', a)).toBe(1);
    expect(await count('deliveries', b)).toBe(0);
    expect((await q('SELECT stripped_fields FROM daily_usage WHERE project_id = $1', [a.projectId]))[0]).toMatchObject({ stripped_fields: 3 });
  });

  it('livemode contradicting a test key is flagged, data stays in the key env', async () => {
    const app = build();
    const t = await tenant(app, 'test');
    await call(app, 'POST', '/v1/ingest', t.key, { records: [{ kind: 'verified', delivery_id: randomUUID(), provider: 'stripe', event_id: 'e1', event_type: 'x.y', livemode: true }] });
    expect((await q('SELECT env_mismatch FROM deliveries WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ env_mismatch: true });
  });

  it('mixed batch → 202 with per-index results; all invalid → 422; counters visible', async () => {
    const app = build();
    const t = await tenant(app);
    const mixed = await call(app, 'POST', '/v1/ingest', t.key, { records: [...rec(randomUUID()).slice(0, 1), { kind: 'nope' }, { kind: 'start', delivery_id: 'not-a-uuid', provider: 'stripe' }] });
    expect(mixed.status).toBe(202);
    expect(mixed.json.results).toEqual([{ index: 0, status: 'accepted' }, { index: 1, status: 'rejected', code: 'invalid_record' }, { index: 2, status: 'rejected', code: 'invalid_record' }]);
    expect((await q('SELECT rejected_records FROM daily_usage WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ rejected_records: 2 });
    const bad = await call(app, 'POST', '/v1/ingest', t.key, { records: [{ kind: 'nope' }] });
    expect(bad.status).toBe(422);
    expect(bad.json.error.code).toBe('invalid_records');
  });

  it('envelope bounds: empty / >25 / not object / bad json / wrong content-type → 400; oversize → 413', async () => {
    const app = build();
    const t = await tenant(app);
    for (const body of [{ records: [] }, { records: Array.from({ length: 26 }, () => ({})) }, { nope: 1 }, [], 'x']) {
      expect((await call(app, 'POST', '/v1/ingest', t.key, body)).status, JSON.stringify(body).slice(0, 30)).toBe(400);
    }
    const bad = await app.inject({ method: 'POST', url: '/v1/ingest', headers: { ...t.key, 'content-type': 'application/json' }, payload: '{"records":[' });
    expect(bad.statusCode).toBe(400);
    const txt = await app.inject({ method: 'POST', url: '/v1/ingest', headers: { ...t.key, 'content-type': 'text/plain' }, payload: 'hi' });
    expect(txt.statusCode).toBeGreaterThanOrEqual(400);
    expect(txt.statusCode).toBeLessThan(500);
    const big = await app.inject({ method: 'POST', url: '/v1/ingest', headers: { ...t.key, 'content-type': 'application/json' }, payload: JSON.stringify({ records: [{ pad: 'x'.repeat(70_000) }] }) });
    expect(big.statusCode).toBe(413);
    expect(await count('deliveries', t)).toBe(0);
  });

  it('retry of the same batch and 25-record batches are safe (no double count)', async () => {
    const app = build();
    const t = await tenant(app);
    const ids = Array.from({ length: 25 }, () => randomUUID());
    const records = ids.map((d) => ({ kind: 'start', delivery_id: d, provider: 'stripe' }));
    expect((await call(app, 'POST', '/v1/ingest', t.key, { records })).status).toBe(202);
    expect((await call(app, 'POST', '/v1/ingest', t.key, { records })).status).toBe(202);
    expect(await count('deliveries', t)).toBe(25);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ deliveries: 25 });
  });

  it('40 parallel requests, one provider event → 1 event, exact counters, only 202s', async () => {
    const app = build();
    const t = await tenant(app);
    const res = await Promise.all(Array.from({ length: 40 }, () => call(app, 'POST', '/v1/ingest', t.key, { records: rec(randomUUID(), 'evt_par') })));
    expect(res.map((r) => r.status).filter((s) => s !== 202)).toEqual([]);
    expect(await count('events', t)).toBe(1);
    expect(await count('deliveries', t)).toBe(40);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ deliveries: 40 });
  });

  it('canary secrets: nowhere in DB, logs or responses (I3)', async () => {
    const app = build();
    const t = await tenant(app);
    // Joined at runtime: repo secret scanning must never see a credential-shaped literal.
    const canary = ['sk', 'live', 'CANARYCANARYCANARY1234'].join('_');
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'abcdefghij'].join('.');
    const r = await call(app, 'POST', '/v1/ingest', t.key, {
      records: [{ kind: 'finish', delivery_id: randomUUID(), provider: 'stripe', outcome: 'failed', error: { message: `Stripe ${canary} Bearer ${jwt} 4242 4242 4242 4242 a@b.co` } }],
    });
    expect(r.status).toBe(202);
    const stored = JSON.stringify(await q('SELECT * FROM deliveries WHERE project_id = $1', [t.projectId]));
    for (const s of [canary, 'eyJhbGciOiJIUzI1NiJ9', '4242 4242', 'a@b.co']) expect(stored).not.toContain(s);
    const all = lines.join('\n') + r.body;
    expect(all).not.toContain(canary);
    expect(all).not.toContain(t.secret);
  });
});

describe('limits + shedding (I14)', () => {
  it('daily quota: 429 + Retry-After, batch atomic, hit visible, replay of stored deliveries still ok', async () => {
    const app = build({ INGEST_DELIVERIES_PER_DAY: '5' });
    const t = await tenant(app);
    const mk = (n: number) => Array.from({ length: n }, () => ({ kind: 'start', delivery_id: randomUUID(), provider: 'stripe' }));
    const first = mk(3);
    expect((await call(app, 'POST', '/v1/ingest', t.key, { records: first })).status).toBe(202);
    const over = await call(app, 'POST', '/v1/ingest', t.key, { records: mk(3) });
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe('quota_exceeded');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect(await count('deliveries', t)).toBe(3);
    expect((await call(app, 'POST', '/v1/ingest', t.key, { records: first })).status).toBe(202);
    expect((await q('SELECT quota_hits FROM daily_usage WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ quota_hits: 1 });
  });

  it('per-key and per-IP rate limits → 429 + Retry-After (checked before DB work)', async () => {
    const app = build({ RATE_LIMIT_INGEST_KEY_PER_MINUTE: '3', RATE_LIMIT_INGEST_IP_PER_MINUTE: '1000' });
    const t = await tenant(app);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await call(app, 'POST', '/v1/ping', t.key, {})).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    const ipApp = build({ RATE_LIMIT_INGEST_IP_PER_MINUTE: '2' });
    const r = await Promise.all([1, 2, 3].map(() => call(ipApp, 'POST', '/v1/ping', {}, {})));
    expect(r.map((x) => x.status)).toEqual([401, 401, 429]);
    expect(Number(r[2]?.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('load shed: saturated pool queue → 503 overloaded + Retry-After, before any DB work', async () => {
    const real = db.poolAs('api');
    const pool = new Proxy(real, { get: (t, p) => (p === 'waitingCount' ? 99 : (Reflect.get(t, p, t) as unknown)) });
    const app = build({ INGEST_MAX_DB_WAITING: '5', INGEST_RETRY_AFTER_SECONDS: '7' }, pool);
    const r = await call(app, 'POST', '/v1/ingest', { authorization: `Bearer sig_test_${'A'.repeat(43)}` }, { records: rec(randomUUID()) });
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe('overloaded');
    expect(r.headers['retry-after']).toBe('7');
  });
});

describe('failure atomicity (I7)', () => {
  it('DB fault mid-batch → no 2xx, nothing persisted, retry after heal → 202 exactly once', async () => {
    const app = build();
    const t = await tenant(app);
    await db.admin.query(`CREATE OR REPLACE FUNCTION api_fail_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
    await db.admin.query(`CREATE TRIGGER api_fail_events_t BEFORE INSERT ON events FOR EACH ROW WHEN (NEW.project_id = '${t.projectId}') EXECUTE FUNCTION api_fail_events()`);
    const d = randomUUID();
    const failed = await call(app, 'POST', '/v1/ingest', t.key, { records: rec(d) });
    await db.admin.query('DROP TRIGGER api_fail_events_t ON events');
    expect(failed.status).toBe(500);
    expect(failed.body).not.toMatch(/injected|events|SQL/i);
    for (const table of ['deliveries', 'events', 'jobs', 'daily_usage']) expect(await count(table, t), table).toBe(0);
    expect((await call(app, 'POST', '/v1/ingest', t.key, { records: rec(d) })).status).toBe(202);
    expect(await count('deliveries', t)).toBe(1);
    expect((await q('SELECT deliveries FROM daily_usage WHERE project_id = $1', [t.projectId]))[0]).toMatchObject({ deliveries: 1 });
  });
});

describe('tenant isolation over HTTP', () => {
  it('A\'s key writes only A; B sees nothing; same delivery_id in both stays separate', async () => {
    const app = build();
    const [a, b] = [await tenant(app), await tenant(app)];
    const d = randomUUID();
    await call(app, 'POST', '/v1/ingest', a.key, { records: rec(d, 'evt_a') });
    await call(app, 'POST', '/v1/ingest', b.key, { records: rec(d, 'evt_b') });
    expect((await q('SELECT event_id FROM deliveries WHERE project_id = $1', [a.projectId]))).toEqual([{ event_id: 'evt_a' }]);
    expect((await q('SELECT event_id FROM deliveries WHERE project_id = $1', [b.projectId]))).toEqual([{ event_id: 'evt_b' }]);
  });
});

describe('schema fuzz (seeded: a failure names its seed)', () => {
  const CANARY = 'sk_live_' + 'FUZZ'.repeat(8); // built at runtime: no credential-looking literal in the repo
  function rng(seed: number): (n: number) => number {
    let s = seed >>> 0;
    return (n) => {
      s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((s / 2 ** 32) * n);
    };
  }
  const junk = (r: (n: number) => number): unknown => {
    const pool: unknown[] = [
      null, true, -1, 0, 1.5, 2 ** 53, 1e308, -(2 ** 31) - 1, '', ' ', 'x'.repeat(101), 'y'.repeat(5000), 'a\u0000b', '\ud800', '‮evil', "'; DROP TABLE events; --",
      '<script>alert(1)</script>', CANARY, `Bearer ${CANARY}`, 'person@example.com', [], [1, 2], {}, { a: { b: { c: 1 } } }, JSON.parse('{"__proto__":{"polluted":1}}') as unknown,
      randomUUID(), '2026-13-40T99:99:99Z', 'custom:' + 'z'.repeat(60),
    ];
    return pool[r(pool.length)];
  };
  const valid = (): Record<string, unknown>[] => {
    const delivery_id = randomUUID();
    const base = { delivery_id, provider: 'stripe' };
    return [
      { kind: 'start', ...base, started_at: '2026-06-01T12:00:00Z', sdk: { version: '1.0.0', runtime: 'node', instance: randomUUID() }, release: 'r1', deploy_env: 'preview' },
      { kind: 'verified', ...base, event_id: 'evt_1', event_type: 'invoice.paid', livemode: false, object_type: 'invoice', object_id: 'in_1' },
      { kind: 'reject', ...base, reason: 'bad_signature' },
      { kind: 'finish', ...base, outcome: 'failed', signature: 'valid', http_status_returned: 500, duration_ms: 12, error: { code: 'e', class: 'Error', message: 'boom' }, steps: [{ name: 'db', ok: false, ms: 1, rows: 0, code: 'x' }] },
      { kind: 'call', ...base, seq: 0, method: 'POST', host: 'api.example.com', status: 200, ms: 3, timeout_set: true, outcome: 'ok', content_class: 'json', size: 10, label: 'crm' },
      { kind: 'sdk_health', sdk_instance: randomUUID(), dropped: 1, retried: 0, last_error_code: 'network' },
    ];
  };
  function mutate(r: (n: number) => number, rec: Record<string, unknown>): unknown {
    if (r(20) === 0) return junk(r); // the whole record is junk
    const out: Record<string, unknown> = { ...rec };
    for (let i = r(4); i > 0; i--) {
      const names = Object.keys(out);
      const name = names[r(names.length)] ?? 'kind';
      const how = r(4);
      if (how === 0) Reflect.deleteProperty(out, name);
      else if (how === 1) out[`extra_${r(5)}`] = junk(r);
      else if (typeof out[name] === 'object' && out[name] !== null && how === 2) out[name] = mutate(r, out[name] as Record<string, unknown>);
      else out[name] = junk(r);
    }
    return out;
  }

  it('300 mutated batches: never 5xx, one result per record, canaries stored nowhere', async () => {
    const app = build({ RATE_LIMIT_IP_PER_MINUTE: '100000', RATE_LIMIT_INGEST_IP_PER_MINUTE: '1000000', RATE_LIMIT_INGEST_KEY_PER_MINUTE: '1000000' });
    const t = await tenant(app);
    const seen = new Set<number>();
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const base = valid();
      const records = Array.from({ length: 1 + r(6) }, () => mutate(r, base[r(base.length)] ?? {}));
      const res = await call(app, 'POST', '/v1/ingest', t.key, { records });
      expect(res.body).not.toContain(CANARY);
      seen.add(res.status);
      // A `__proto__` key = prototype-pollution attempt: the body parser refuses the whole request.
      if (JSON.stringify(records).includes('"__proto__"')) {
        expect([seed, res.status]).toEqual([seed, 400]);
        continue;
      }
      expect([seed, [202, 422].includes(res.status)]).toEqual([seed, true]);
      expect([seed, res.json.results.length]).toEqual([seed, records.length]);
    }
    expect([...seen].sort()).toEqual([202, 400, 422]); // the corpus reaches accept, reject and parser-refusal paths
    for (const table of ['deliveries', 'delivery_calls', 'events', 'sdk_health', 'daily_usage', 'event_types', 'jobs']) {
      expect([table, JSON.stringify(await q(`SELECT * FROM ${table}`)).includes(CANARY)]).toEqual([table, false]);
    }
    expect(lines.join('')).not.toContain(CANARY);
  }, 120_000);
});
