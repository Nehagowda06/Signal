import { listRoutes, processRouteJob, runRetention, sweepRequests, withUserTx } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { fixGuide, ingestRecord, type EnvKind, type IngestRecord, type RequestRecord } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { at, incidents, ingest, uuid, type Env, type Tenant } from './helpers';

// P3.1 / P4.2 / P4.3 end to end on real Postgres: request records → buckets → `route` job → incidents → recovery.
let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
}, 120_000);
afterAll(async () => {
  await env.db.drop();
});

const tenant = (kind: EnvKind = 'live'): Promise<Tenant> => createTestTenant(env.api, kind);
const INSTANCE = uuid();
const req = (status: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
  kind: 'request', sdk_instance: INSTANCE, request_id: uuid(), phase: 'end', route: '/api/pay', method: 'POST', status, ms: 40, deploy_env: 'production', ...over,
});
const times = (n: number, status: number, over: Partial<RequestRecord> = {}): RequestRecord[] => Array.from({ length: n }, () => req(status, over));
const send = async (t: Tenant, records: IngestRecord[], ms: number) => {
  for (let i = 0; i < records.length; i += 25) await ingest(env, t, records.slice(i, i + 25), at(ms));
};
const judge = (t: Tenant, ms: number) => processRouteJob(env.worker, { projectId: t.projectId, environmentId: t.environmentId, now: at(ms) });
const open = async (t: Tenant) => (await incidents(env, t)).filter((i) => i.status === 'open').map((i) => `${i.kind} ${i.subject_key}`).sort();
const stats = async (t: Tenant) => (await env.q<{ total: number; incomplete: number; server_err: number }>(
  'SELECT COALESCE(sum(total),0)::int AS total, COALESCE(sum(incomplete),0)::int AS incomplete, COALESCE(sum(server_err),0)::int AS server_err FROM route_stats WHERE environment_id = $1', [t.environmentId]))[0];

describe('the record', () => {
  it('accepts a route template and refuses values: no query, no spaces, no free text, an end needs a status', () => {
    expect(ingestRecord.safeParse(req(200, { route: '/api/users/[id]' })).success).toBe(true);
    for (const route of ['/api?token=abc', '/api/a b', '/u/me@x.com', 'x'.repeat(101)]) expect(ingestRecord.safeParse(req(200, { route })).success).toBe(false);
    expect(ingestRecord.safeParse({ ...req(200), status: undefined }).success).toBe(false);
  });
});

describe('counting', () => {
  it('a replayed batch changes nothing, a raw id in a path is folded into the template, and one job is pending', async () => {
    const t = await tenant();
    const records = [req(200, { route: '/api/orders/12345' }), req(500, { route: '/api/orders/99' })];
    await send(t, records, 0);
    await send(t, records, 1000);
    expect(await stats(t)).toMatchObject({ total: 2, server_err: 1 });
    expect(await env.q('SELECT DISTINCT route FROM route_stats WHERE environment_id = $1', [t.environmentId])).toEqual([{ route: '/api/orders/:id' }]);
    expect(await env.q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'route' AND status = 'pending'", [t.projectId])).toHaveLength(1);
  });
  it('more than 100 routes are grouped, and the daily cap drops route records only', async () => {
    const t = await tenant();
    await send(t, Array.from({ length: 105 }, (_, i) => req(200, { route: `/r/n-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}` })), 0);
    expect((await env.q<{ n: number }>('SELECT count(DISTINCT route)::int AS n FROM route_stats WHERE environment_id = $1', [t.environmentId]))[0]?.n).toBe(101);
    await env.q('UPDATE request_usage SET requests = 100000 WHERE environment_id = $1', [t.environmentId]);
    const out = await ingest(env, t, [req(200)], at(1000));
    expect(out).toMatchObject({ requestOverflow: 1 });
  });
  it('the dashboard reads one line per route and deployment with an upper bound for p95, and only its owner', async () => {
    const t = await tenant();
    await send(t, [...times(19, 200, { ms: 90 }), req(200, { ms: 4000 }), req(200, { deploy_env: 'preview' })], 0);
    const rows = await withUserTx(env.api, t.userId, (tx) => listRoutes(tx, { projectId: t.projectId, env: 'live', now: at(1000) }));
    expect(rows.map((r) => [r.deployEnv, r.requests, r.p95])).toEqual([['preview', 1, { ms: 100, over: false }], ['production', 20, { ms: 100, over: false }]]);
    const other = await tenant();
    await expect(withUserTx(env.api, other.userId, (tx) => listRoutes(tx, { projectId: t.projectId, env: 'live', now: at(1000) }))).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('incidents', () => {
  it('a few 500s among successes stay quiet; a failing share opens; clean traffic later resolves', async () => {
    const t = await tenant();
    await send(t, [...times(20, 200), ...times(3, 500)], 0);
    expect(await judge(t, 1000)).toEqual({ opened: 0, resolved: 0 });
    await send(t, times(5, 500, { error_code: 'typeerror' }), 2000);
    expect((await judge(t, 3000)).opened).toBe(1);
    expect(await open(t)).toEqual(['route_errors production:POST /api/pay']);
    const [inc] = await incidents(env, t);
    const [row] = await env.q<{ last_evidence: Record<string, string | number> }>('SELECT last_evidence FROM incidents WHERE id = $1', [inc?.id]);
    expect(row?.last_evidence).toMatchObject({ route: 'POST /api/pay', errors: 8, error_code: 'typeerror' });
    expect(fixGuide({ kind: 'route_errors', evidence: row?.last_evidence ?? {} })).toMatchObject({ code: 'PROC_ROUTE_ERRORS', generic: false });
    const later = 3_600_000;
    expect(await judge(t, later)).toEqual({ opened: 0, resolved: 0 }); // no traffic: unknown is not a pass
    await send(t, times(5, 200), later);
    expect(await judge(t, later + 1000)).toEqual({ opened: 0, resolved: 1 });
  });

  it('a request that only started is counted as never finished; a late answer takes that back', async () => {
    const t = await tenant();
    const slow = req(200, { max_ms: 10_000 });
    await send(t, [{ ...slow, phase: 'start', status: undefined }], 0);
    await send(t, times(3, 200), 0);
    expect(await sweepRequests(env.worker, { now: at(20_000), limit: 100 })).toEqual({ swept: 0 });
    expect((await sweepRequests(env.worker, { now: at(41_000), limit: 100 })).swept).toBeGreaterThanOrEqual(1);
    expect(await stats(t)).toMatchObject({ total: 3, incomplete: 1 });
    expect((await judge(t, 42_000)).opened).toBe(1);
    expect(await open(t)).toEqual(['route_incomplete production:POST /api/pay']);
    await send(t, [slow], 43_000);
    await send(t, [slow], 44_000);
    expect(await stats(t)).toMatchObject({ total: 4, incomplete: 0 });
    expect(await judge(t, 45_000)).toEqual({ opened: 0, resolved: 1 });
  });

  it('close to the declared time limit', async () => {
    const t = await tenant();
    await send(t, times(2, 200, { ms: 8500, max_ms: 10_000 }), 0);
    expect((await judge(t, 1000)).opened).toBe(1);
    expect(await open(t)).toEqual(['route_slow production:POST /api/pay']);
  });

  it('sign-in refusals: judged against the usual share, and against a high bar when there is no history', async () => {
    const t = await tenant();
    await send(t, [...times(38, 200), ...times(2, 401)], 0);
    await judge(t, 1000);
    const later = 3 * 3_600_000;
    await send(t, [...times(4, 200), ...times(8, 401)], later);
    await judge(t, later + 1000);
    expect(await open(t)).toEqual(['auth_failure_spike production:POST /api/pay']);
    const fresh = await tenant();
    await send(fresh, [...times(4, 200), ...times(6, 401)], 0);
    expect(await judge(fresh, 1000)).toEqual({ opened: 0, resolved: 0 }); // no history: 60% is not enough
    await send(fresh, times(30, 403), 2000);
    expect((await judge(fresh, 3000)).opened).toBe(1);
  });

  it('two response shapes for the same status open one incident; one shape again resolves it', async () => {
    const t = await tenant();
    const json = { family: 'json_other' as const, keys: 'id:string' };
    await send(t, [...times(3, 200, { shape: json }), ...times(3, 200, { shape: { family: 'html', keys: '' } })], 0);
    expect((await judge(t, 1000)).opened).toBe(1);
    expect(await open(t)).toEqual(['response_inconsistent production:POST /api/pay']);
    await send(t, times(3, 200, { shape: json }), 2 * 3_600_000);
    expect(await judge(t, 2 * 3_600_000 + 1000)).toMatchObject({ resolved: 1 });
  });

  it('an outside API: one wrong reply is noise, two in a row open an incident, a right one resolves it; a replay is not a second', async () => {
    const t = await tenant();
    const verdict = (over: Record<string, unknown> = {}) => ({ kind: 'expect', sdk_instance: INSTANCE, check_id: uuid(), label: 'rates', host: 'api.example.com', result: 'mismatch', status: 200, content_class: 'html', reasons: ['content_type'], missing: [], extra: [], ...over }) as IngestRecord;
    const first = verdict();
    await send(t, [first], 0);
    await send(t, [first], 100);
    expect(await judge(t, 1000)).toEqual({ opened: 0, resolved: 0 });
    await send(t, [verdict()], 2000);
    expect((await judge(t, 3000)).opened).toBe(1);
    expect((await judge(t, 4000)).opened).toBe(0);
    expect(await open(t)).toEqual(['third_party_unexpected rates@api.example.com']);
    const [inc] = await incidents(env, t);
    const [row] = await env.q<{ last_evidence: Record<string, string> }>('SELECT last_evidence FROM incidents WHERE id = $1', [inc?.id]);
    expect(fixGuide({ kind: 'third_party_unexpected', evidence: row?.last_evidence ?? {} })).toMatchObject({ code: 'NET_HTML_REPLY' });
    await send(t, [verdict({ result: 'match', reasons: [], content_class: 'json' })], 5000);
    expect(await judge(t, 6000)).toEqual({ opened: 0, resolved: 1 });
  });

  it('retention removes request ids after two days and counts after the data window', async () => {
    const t = await tenant();
    await send(t, times(2, 200), 0);
    const o = { batch: 1000, maxBatches: 5, pauseMs: 0, days: 30, incidentDays: 90 };
    await runRetention(env.worker, { ...o, now: at(3 * 86_400_000) });
    expect(await env.q('SELECT 1 FROM request_seen WHERE environment_id = $1', [t.environmentId])).toHaveLength(0);
    expect(await stats(t)).toMatchObject({ total: 2 });
    await runRetention(env.worker, { ...o, now: at(31 * 86_400_000) });
    expect(await stats(t)).toMatchObject({ total: 0 });
  });
});
