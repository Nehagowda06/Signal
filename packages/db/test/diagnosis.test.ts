import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteProbe, getProbe, listMonitors, loadDiagnosisFacts, MIGRATIONS_DIR, putProbe, runProbeNow, withUserTx, type Pool } from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

// P2.6: diagnosis facts and the endpoint probe row (monitors.kind = endpoint_probe). Role api, owner-scoped.
let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
}, 120_000);
afterAll(async () => {
  await db.drop();
});

type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const NOW = new Date('2026-06-01T12:00:00Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const DAY = 86_400_000;

const envOf = async (t: Tenant, kind: 'test' | 'live'): Promise<string> => {
  const id = (await db.admin.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [t.projectId, kind])).rows[0]?.id;
  if (id === undefined) throw new Error('no environment');
  return id;
};
async function delivery(t: Tenant, kind: 'test' | 'live', o: { at: string; signature?: string; outcome?: string | null; synthetic?: boolean; mismatch?: boolean }): Promise<void> {
  await db.admin.query(
    `INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, signature, outcome, synthetic, env_mismatch, first_received_at, last_received_at)
     VALUES ($1, $2, $3, 'stripe', $4, $5, $6, $7, $8, $8)`,
    [t.projectId, await envOf(t, kind), randomUUID(), o.signature ?? 'valid', o.outcome === undefined ? 'processed' : o.outcome, o.synthetic ?? false, o.mismatch ?? false, o.at],
  );
}
const facts = (t: Tenant, env: 'test' | 'live' = 'test', now = NOW) => withUserTx(api, t.userId, (tx) => loadDiagnosisFacts(tx, { projectId: t.projectId, env, now }));
const probe = (t: Tenant, url: string, env: 'test' | 'live' = 'test', now = NOW) =>
  withUserTx(api, t.userId, (tx) => putProbe(tx, { projectId: t.projectId, env, url, host: new URL(url).hostname, timeoutMs: 5000, intervalSeconds: 300, now }));

describe('facts', () => {
  it('a fresh environment: nothing received, no probe, no ping', async () => {
    const t = await createTestTenant(api);
    expect(await facts(t)).toMatchObject({
      env: 'test', sdkPingAt: null, eventsEver: 0, lastEventAt: null, otherModeEvents: 0, validSignatures: 0, invalidSignatures: 0, uncheckedSignatures: 0,
      envMismatches: 0, processed: 0, failed: 0, openEnvVarMissing: 0, probe: null,
    });
  });
  it('counts signatures, outcomes and mismatches in the window; older ones only count as "ever"; synthetic events never count', async () => {
    const t = await createTestTenant(api);
    await delivery(t, 'test', { at: ago(DAY), signature: 'valid', outcome: 'processed' });
    await delivery(t, 'test', { at: ago(2 * DAY), signature: 'invalid', outcome: null });
    await delivery(t, 'test', { at: ago(3 * DAY), signature: 'not_checked', outcome: 'failed', mismatch: true });
    await delivery(t, 'test', { at: ago(30 * DAY), signature: 'valid', outcome: 'processed' }); // outside the 7 day window
    await delivery(t, 'test', { at: ago(1000), synthetic: true }); // the test button
    const f = await facts(t);
    expect(f).toMatchObject({ eventsEver: 4, validSignatures: 1, invalidSignatures: 1, uncheckedSignatures: 1, envMismatches: 1, processed: 1, failed: 1 });
    expect(f.lastEventAt).toBe(ago(DAY));
  });
  it('the other mode is counted separately, and an environment never sees the other\'s events as its own', async () => {
    const t = await createTestTenant(api);
    await delivery(t, 'test', { at: ago(1000) });
    await delivery(t, 'test', { at: ago(2000) });
    expect(await facts(t, 'live')).toMatchObject({ env: 'live', eventsEver: 0, otherModeEvents: 2 });
    expect(await facts(t, 'test')).toMatchObject({ eventsEver: 2, otherModeEvents: 0 });
  });
  it('SDK ping and open env_var_missing incidents are read; a resolved one is not', async () => {
    const t = await createTestTenant(api);
    const env = await envOf(t, 'test');
    await db.admin.query('INSERT INTO env_pings (environment_id, project_id, first_ping_at, last_ping_at) VALUES ($1, $2, $3, $3)', [env, t.projectId, ago(5000)]);
    const inc = (name: string, status: string) => db.admin.query(
      `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, status, basis, confidence, first_seen_at, last_seen_at, resolved_at)
       VALUES ($1, $2, 'env_var_missing', $3, 'high', $4, 'evidence', 'high', $5, $5, CASE WHEN $4 = 'resolved' THEN $5::timestamptz END)`,
      [t.projectId, env, name, status, NOW.toISOString()]);
    await inc('A_KEY', 'open');
    await inc('B_KEY', 'resolved');
    const f = await facts(t);
    expect(f.sdkPingAt).toBe(ago(5000));
    expect(f.openEnvVarMissing).toBe(1);
  });
  it('another user\'s project is not found, never an empty answer', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await expect(withUserTx(api, b.userId, (tx) => loadDiagnosisFacts(tx, { projectId: a.projectId, env: 'test', now: NOW }))).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('endpoint probe', () => {
  it('create → same URL again is a no-op → new URL replaces it and resets the result → delete', async () => {
    const t = await createTestTenant(api);
    const p1 = await probe(t, 'https://abc.example.com/functions/v1/stripe-webhook');
    expect(p1).toMatchObject({ url: 'https://abc.example.com/functions/v1/stripe-webhook', enabled: true });
    expect(p1.checked.checkedAt).toBeNull();
    await db.admin.query(`UPDATE monitors SET last_checked_at = $2, last_class = 'pass', last_status = 404 WHERE project_id = $1 AND kind = 'endpoint_probe'`, [t.projectId, ago(1000)]);
    expect((await probe(t, 'https://abc.example.com/functions/v1/stripe-webhook')).checked.status).toBe(404); // untouched
    const p2 = await probe(t, 'https://abc.example.com/functions/v1/other');
    expect(p2.url).toBe('https://abc.example.com/functions/v1/other');
    expect(await db.admin.query(`SELECT count(*)::int AS n FROM monitors WHERE project_id = $1 AND kind = 'endpoint_probe'`, [t.projectId])).toMatchObject({ rows: [{ n: 1 }] });
    await withUserTx(api, t.userId, (tx) => deleteProbe(tx, { projectId: t.projectId, env: 'test', now: NOW }));
    expect(await withUserTx(api, t.userId, (tx) => getProbe(tx, { projectId: t.projectId, env: 'test' }))).toBeNull();
    await expect(withUserTx(api, t.userId, (tx) => deleteProbe(tx, { projectId: t.projectId, env: 'test', now: NOW }))).rejects.toMatchObject({ code: 'not_found' });
  });
  it('is stored as a judgement-free check: any HTTP status passes, one failure is enough, nothing alerts', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    const r = await db.admin.query<{ expected_status: unknown; fail_threshold: number; recover_threshold: number; interval_s: number; kind: string }>(
      `SELECT expected_status, fail_threshold, recover_threshold, interval_s, kind FROM monitors WHERE project_id = $1`, [t.projectId]);
    expect(r.rows[0]).toMatchObject({ expected_status: [{ from: 100, to: 599 }], fail_threshold: 1, recover_threshold: 1, kind: 'endpoint_probe' });
    expect(r.rows[0]?.interval_s).toBeGreaterThanOrEqual(3600);
  });
  it('one per environment: test and live each have their own; two parallel sets leave exactly one', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://a.example.com/x', 'test');
    await probe(t, 'https://b.example.com/x', 'live');
    await Promise.all([probe(t, 'https://c.example.com/1'), probe(t, 'https://c.example.com/2'), probe(t, 'https://c.example.com/3')]);
    const rows = await db.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM monitors WHERE project_id = $1 AND kind = 'endpoint_probe' GROUP BY environment_id`, [t.projectId]);
    expect(rows.rows.map((x) => x.n)).toEqual([1, 1]);
    expect((await withUserTx(api, t.userId, (tx) => getProbe(tx, { projectId: t.projectId, env: 'live' })))?.url).toBe('https://b.example.com/x');
  });
  it('is invisible to the monitors list and does not use the monitor quota', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    expect(await withUserTx(api, t.userId, (tx) => listMonitors(tx, t.projectId, 'test'))).toEqual([]);
  });
  it('another user cannot read, change or run it', async () => {
    const a = await createTestTenant(api);
    const b = await createTestTenant(api);
    await probe(a, 'https://abc.example.com/hook');
    expect(await withUserTx(api, b.userId, (tx) => getProbe(tx, { projectId: a.projectId, env: 'test' }))).toBeNull();
    await expect(withUserTx(api, b.userId, (tx) => runProbeNow(tx, { projectId: a.projectId, env: 'test', now: NOW, minGapSeconds: 60 }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(withUserTx(api, b.userId, (tx) => deleteProbe(tx, { projectId: a.projectId, env: 'test', now: NOW }))).rejects.toMatchObject({ code: 'not_found' });
  });
  it('run now makes it due; a result younger than the gap refuses', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    await db.admin.query(`UPDATE monitors SET next_run_at = $2, last_checked_at = $3 WHERE project_id = $1`, [t.projectId, ago(-3_000_000), ago(10_000)]);
    await expect(withUserTx(api, t.userId, (tx) => runProbeNow(tx, { projectId: t.projectId, env: 'test', now: NOW, minGapSeconds: 60 }))).rejects.toMatchObject({ code: 'rate_limited' });
    await db.admin.query(`UPDATE monitors SET last_checked_at = $2 WHERE project_id = $1`, [t.projectId, ago(120_000)]);
    const r = await withUserTx(api, t.userId, (tx) => runProbeNow(tx, { projectId: t.projectId, env: 'test', now: NOW, minGapSeconds: 60 }));
    expect(r.nextRunAt.toISOString()).toBe(NOW.toISOString());
  });
  it('the facts carry the probe result as recorded', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    await db.admin.query(`UPDATE monitors SET last_checked_at = $2, last_class = 'pass', last_status = 401 WHERE project_id = $1`, [t.projectId, ago(1000)]);
    expect((await facts(t)).probe).toEqual({ checkedAt: ago(1000), class: 'pass', status: 401, errorCode: null });
  });
  it('the kind cannot be changed after the fact, and only valid kinds exist', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    expect(await code(db.admin.query(`UPDATE monitors SET kind = 'bogus' WHERE project_id = $1`, [t.projectId]))).toBe('23514');
  });
});

describe('migration 1765361700000_monitor_kind (rows present)', () => {
  const sql = readFileSync(`${MIGRATIONS_DIR}/1765361700000_monitor_kind.sql`, 'utf8');
  const [up = '', down = ''] = sql.replace('-- Up Migration', '').split('-- Down Migration');
  const monitors = (t: Tenant) => db.admin.query<{ kind: string; name: string }>('SELECT kind, name FROM monitors WHERE project_id = $1 ORDER BY name', [t.projectId]);

  it('down removes only the probes and the column; up again puts every old row back as an http monitor', async () => {
    const t = await createTestTenant(api);
    await probe(t, 'https://abc.example.com/hook');
    await db.admin.query(
      `INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status) VALUES ($1, $2, 'Health', 'https://api.example.com/h', 'api.example.com', 300, 5000, '[{"from":200,"to":299}]')`,
      [t.projectId, await envOf(t, 'test')]);
    expect((await monitors(t)).rows).toEqual([{ kind: 'http', name: 'Health' }, { kind: 'endpoint_probe', name: 'Webhook endpoint check' }]);
    const other = await createTestTenant(api); // another tenant's rows are untouched too
    await probe(other, 'https://def.example.com/hook');
    try {
      await db.admin.query(down);
      expect((await db.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'monitors' AND column_name = 'kind'`)).rowCount).toBe(0);
      expect((await db.admin.query('SELECT name FROM monitors WHERE project_id = $1', [t.projectId])).rows).toEqual([{ name: 'Health' }]);
    } finally {
      await db.admin.query(up);
    }
    expect((await monitors(t)).rows).toEqual([{ kind: 'http', name: 'Health' }]);
    await db.admin.query(`INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, kind) VALUES ($1, $2, 'P', 'https://abc.example.com/h', 'abc.example.com', 3600, 5000, '[{"from":100,"to":599}]', 'endpoint_probe')`, [t.projectId, await envOf(t, 'test')]);
    expect(await code(db.admin.query(`INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, kind) VALUES ($1, $2, 'P2', 'https://abc.example.com/h', 'abc.example.com', 3600, 5000, '[{"from":100,"to":599}]', 'endpoint_probe')`, [t.projectId, await envOf(t, 'test')]))).toBe('23505'); // one probe per environment is back
  });
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
}
