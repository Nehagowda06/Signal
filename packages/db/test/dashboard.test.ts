import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EnvKind, IncidentKind } from '@signal/shared';
import {
  acknowledgeProjectIncident, createProject, getDelivery, getOverview, getProjectIncident, getSetupStatus, listDeliveries, listIncidentLinks, listIncidents,
  listMonitorChecks, resolveProjectIncident, withUserTx, type PageCursor, type Pool,
} from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
});
afterAll(async () => {
  await db.drop();
});

const NOW = new Date('2026-12-10T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const H = 3_600_000;
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

type Tenant = Awaited<ReturnType<typeof createTestTenant>>;
const tenant = (): Promise<Tenant> => createTestTenant(api);
const as = <T>(t: { userId: string }, fn: Parameters<typeof withUserTx<T>>[2]): Promise<T> => withUserTx(api, t.userId, fn);
async function envId(projectId: string, kind: EnvKind): Promise<string> {
  const r = await q<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [projectId, kind]);
  const id = r[0]?.id;
  if (id === undefined) throw new Error('no env');
  return id;
}
/** A second project of the SAME user (cross-project guard). */
async function secondProject(t: Tenant): Promise<{ projectId: string; testEnvId: string }> {
  const p = await as(t, (tx) => createProject(tx, { name: 'other', workflow: 'custom', maxProjects: 5 }));
  return { projectId: p.id, testEnvId: await envId(p.id, 'test') };
}

interface Seed {
  id?: string;
  provider?: string;
  eventId?: string | null;
  eventType?: string | null;
  signature?: string;
  outcome?: string | null;
  synthetic?: boolean;
  conflict?: boolean;
  envMismatch?: boolean;
  at?: string;
}
async function delivery(projectId: string, environmentId: string, o: Seed = {}): Promise<string> {
  const id = o.id ?? randomUUID();
  const at = o.at ?? NOW.toISOString();
  await q(
    `INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, event_id, event_type, signature, outcome, synthetic, conflict, env_mismatch, first_received_at, last_received_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
    [projectId, environmentId, id, o.provider ?? 'stripe', o.eventId ?? null, o.eventType ?? 'invoice.paid', o.signature ?? 'valid',
      o.outcome === undefined ? 'processed' : o.outcome, o.synthetic ?? false, o.conflict ?? false, o.envMismatch ?? false, at],
  );
  return id;
}

interface IncSeed {
  kind?: IncidentKind;
  status?: 'open' | 'acknowledged' | 'resolved';
  severity?: 'low' | 'medium' | 'high';
  lastSeen?: string;
  subject?: string;
  evidence?: Record<string, unknown> | null;
}
async function incident(projectId: string, environmentId: string, o: IncSeed = {}): Promise<string> {
  const status = o.status ?? 'open';
  const last = o.lastSeen ?? NOW.toISOString();
  const r = await q<{ id: string }>(
    `INSERT INTO incidents (project_id, environment_id, kind, subject_key, severity, basis, confidence, status, occurrence_count, first_seen_at, last_seen_at, last_evidence, resolved_at, resolved_by)
     VALUES ($1, $2, $3, $4, $5, 'evidence', 'high', $6, 1, $7, $7, $8::jsonb, $9, $10) RETURNING id`,
    [projectId, environmentId, o.kind ?? 'failed', o.subject ?? `s-${randomUUID()}`, o.severity ?? 'high', status, last, JSON.stringify(o.evidence ?? { error_class: 'Error' }),
      status === 'resolved' ? last : null, status === 'resolved' ? 'auto' : null],
  );
  const id = r[0]?.id;
  if (id === undefined) throw new Error('no incident');
  return id;
}

/** Walk every page; fails on an endless cursor chain. */
async function drain<T>(next: (after: PageCursor | undefined) => Promise<{ items: T[]; next: PageCursor | null }>): Promise<T[][]> {
  const pages: T[][] = [];
  let after: PageCursor | undefined;
  for (let n = 0; n < 50; n++) {
    const p = await next(after);
    pages.push(p.items);
    if (p.next === null) return pages;
    after = p.next;
  }
  throw new Error('cursor chain does not end');
}

describe('incidents list', () => {
  it('keyset pages cover everything once, newest first; ties on the same timestamp and microsecond neighbours are neither skipped nor repeated', async () => {
    const t = await tenant();
    const ids: string[] = [];
    // 3 incidents share one timestamp; 3 differ by single microseconds; 2 are older.
    for (const ts of ['2026-12-10 11:00:00.000003+00', '2026-12-10 11:00:00.000002+00', '2026-12-10 11:00:00.000001+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00', '2026-12-10 09:00:00+00', '2026-12-10 08:00:00+00']) {
      ids.push(await incident(t.projectId, t.environmentId, { lastSeen: ts }));
    }
    const pages = await drain((after) => as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'test', after, limit: 3 })));
    expect(pages.map((p) => p.length)).toEqual([3, 3, 2]);
    const seen = pages.flat().map((i) => i.id);
    expect(new Set(seen).size).toBe(8);
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(seen.slice(0, 3)).toEqual([ids[0], ids[1], ids[2]]); // microsecond order kept
  });

  it('stable under inserts: new incidents land ahead of the cursor and never shift later pages', async () => {
    const t = await tenant();
    for (let n = 0; n < 6; n++) await incident(t.projectId, t.environmentId, { lastSeen: ago((n + 1) * H) });
    const first = await as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'test', limit: 3 }));
    await incident(t.projectId, t.environmentId, { lastSeen: ago(0) }); // arrives while the user is paging
    const second = await as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'test', after: first.next ?? undefined, limit: 3 }));
    const all = await as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'test', limit: 100 }));
    expect(second.items.map((i) => i.id)).toEqual(all.items.slice(4, 7).map((i) => i.id)); // the 3 older ones, intact
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(6);
  });

  it('filters: active = open+acknowledged, status, kind; environments never mix', async () => {
    const t = await tenant();
    const live = await envId(t.projectId, 'live');
    const open = await incident(t.projectId, t.environmentId, { status: 'open', kind: 'failed' });
    const ack = await incident(t.projectId, t.environmentId, { status: 'acknowledged', kind: 'incomplete' });
    const done = await incident(t.projectId, t.environmentId, { status: 'resolved', kind: 'failed' });
    await incident(t.projectId, live, { status: 'open' });
    const list = (status?: 'open' | 'acknowledged' | 'resolved' | 'active', kind?: IncidentKind) =>
      as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'test', status, kind, limit: 50 })).then((p) => p.items.map((i) => i.id).sort());
    expect(await list()).toEqual([open, ack, done].sort());
    expect(await list('active')).toEqual([open, ack].sort());
    expect(await list('resolved')).toEqual([done]);
    expect(await list(undefined, 'incomplete')).toEqual([ack]);
    expect(await list('open', 'incomplete')).toEqual([]);
    const lv = await as(t, (tx) => listIncidents(tx, { projectId: t.projectId, env: 'live', limit: 50 }));
    expect(lv.items).toHaveLength(1);
  });

  it("tenant isolation: another user's project looks exactly like an unknown project (not_found)", async () => {
    const [a, b] = [await tenant(), await tenant()];
    await incident(a.projectId, a.environmentId);
    await expect(as(b, (tx) => listIncidents(tx, { projectId: a.projectId, env: 'test', limit: 50 }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(b, (tx) => listIncidents(tx, { projectId: randomUUID(), env: 'test', limit: 50 }))).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('incident detail + transitions', () => {
  it("another project's incident (same owner) and another user's incident are both not_found", async () => {
    const [a, b] = [await tenant(), await tenant()];
    const other = await secondProject(a);
    const id = await incident(a.projectId, a.environmentId);
    await expect(as(a, (tx) => getProjectIncident(tx, other.projectId, id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(b, (tx) => getProjectIncident(tx, a.projectId, id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(a, (tx) => resolveProjectIncident(tx, other.projectId, id, NOW))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(a, (tx) => acknowledgeProjectIncident(tx, other.projectId, id, NOW))).rejects.toMatchObject({ code: 'not_found' });
    expect((await q<{ status: string }>('SELECT status FROM incidents WHERE id = $1', [id]))[0]?.status).toBe('open'); // untouched
    expect((await as(a, (tx) => getProjectIncident(tx, a.projectId, id))).env).toBe('test');
  });

  it('acknowledge is idempotent and audited once; resolve enqueues exactly ONE recovery job and one audit row, also when repeated', async () => {
    const t = await tenant();
    const id = await incident(t.projectId, t.environmentId);
    const a1 = await as(t, (tx) => acknowledgeProjectIncident(tx, t.projectId, id, NOW, 'req-1'));
    const a2 = await as(t, (tx) => acknowledgeProjectIncident(tx, t.projectId, id, new Date(NOW.getTime() + 1000), 'req-2'));
    expect(a1.status).toBe('acknowledged');
    expect(a2.acknowledgedAt).toEqual(a1.acknowledgedAt); // second call changed nothing
    const r1 = await as(t, (tx) => resolveProjectIncident(tx, t.projectId, id, NOW, 'req-3'));
    const r2 = await as(t, (tx) => resolveProjectIncident(tx, t.projectId, id, new Date(NOW.getTime() + 1000), 'req-4'));
    expect(r1).toMatchObject({ status: 'resolved', resolvedBy: 'user' });
    expect(r2.resolvedAt).toEqual(r1.resolvedAt);
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId])).toHaveLength(1);
    const audit = await q<{ action: string; target_id: string }>("SELECT action, target_id FROM audit_log WHERE project_id = $1 AND action LIKE 'incident.%' ORDER BY id", [t.projectId]);
    expect(audit).toEqual([{ action: 'incident.acknowledge', target_id: id }, { action: 'incident.resolve', target_id: id }]);
  });

  it('concurrent resolves (and a resolve racing an auto-resolve) produce one recovery job and one audit row', async () => {
    const t = await tenant();
    const id = await incident(t.projectId, t.environmentId);
    const results = await Promise.all(Array.from({ length: 6 }, (_, n) => as(t, (tx) => resolveProjectIncident(tx, t.projectId, id, NOW, `req-${n}`))));
    expect(results.every((r) => r.status === 'resolved')).toBe(true);
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId])).toHaveLength(1);
    expect(await q("SELECT 1 FROM audit_log WHERE target_id = $1 AND action = 'incident.resolve'", [id])).toHaveLength(1);

    // Auto-resolved by a worker first: the user's click is a no-op (no mail, no audit).
    const auto = await incident(t.projectId, t.environmentId, { status: 'resolved' });
    const before = await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId]);
    expect((await as(t, (tx) => resolveProjectIncident(tx, t.projectId, auto, NOW))).resolvedBy).toBe('auto');
    expect(await q("SELECT 1 FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId])).toHaveLength(before.length);
  });

  it('links: bounded, newest first, own project only', async () => {
    const t = await tenant();
    const other = await secondProject(t);
    const id = await incident(t.projectId, t.environmentId);
    for (let n = 0; n < 5; n++) {
      await q(`INSERT INTO incident_links (incident_id, project_id, environment_id, kind, link_key, provider, delivery_id, created_at) VALUES ($1, $2, $3, 'failed', $4, 'stripe', $5, $6)`,
        [id, t.projectId, t.environmentId, `d:${n}`, randomUUID(), ago(n * 1000)]);
    }
    const links = await as(t, (tx) => listIncidentLinks(tx, t.projectId, id, 3));
    expect(links).toHaveLength(3);
    expect(links[0]?.createdAt.getTime()).toBeGreaterThan(links[2]?.createdAt.getTime() ?? 0);
    expect(await as(t, (tx) => listIncidentLinks(tx, other.projectId, id, 3))).toEqual([]);
  });
});

describe('deliveries list + detail', () => {
  it('pages by server receive time with microsecond precision: no row skipped or repeated, even for identical timestamps', async () => {
    const t = await tenant();
    const ids: string[] = [];
    for (const at of ['2026-12-10 11:00:00.000003+00', '2026-12-10 11:00:00.000002+00', '2026-12-10 11:00:00.000001+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00']) {
      ids.push(await delivery(t.projectId, t.environmentId, { at }));
    }
    for (const limit of [1, 2, 3]) {
      const pages = await drain((after) => as(t, (tx) => listDeliveries(tx, { projectId: t.projectId, env: 'test', after, limit })));
      const seen = pages.flat().map((d) => d.deliveryId);
      expect(seen).toHaveLength(7);
      expect([...seen].sort()).toEqual([...ids].sort());
      expect(seen.slice(0, 3)).toEqual([ids[0], ids[1], ids[2]]);
    }
  });

  it('stable under inserts (new rows sort ahead of the cursor)', async () => {
    const t = await tenant();
    for (let n = 0; n < 6; n++) await delivery(t.projectId, t.environmentId, { at: ago((n + 1) * 1000) });
    const first = await as(t, (tx) => listDeliveries(tx, { projectId: t.projectId, env: 'test', limit: 3 }));
    await delivery(t.projectId, t.environmentId, { at: ago(0) });
    const rest = await drain((after) => as(t, (tx) => listDeliveries(tx, { projectId: t.projectId, env: 'test', after: after ?? first.next ?? undefined, limit: 3 })));
    expect(new Set([...first.items, ...rest.flat()].map((d) => d.deliveryId)).size).toBe(6);
  });

  it('filters: provider, event type, outcome incl. in_progress, signature, flags; environments never mix', async () => {
    const t = await tenant();
    const live = await envId(t.projectId, 'live');
    const ok = await delivery(t.projectId, t.environmentId, { provider: 'stripe', eventType: 'invoice.paid', outcome: 'processed', at: ago(1000) });
    const bad = await delivery(t.projectId, t.environmentId, { provider: 'stripe', eventType: 'charge.failed', outcome: 'failed', at: ago(2000) });
    const run = await delivery(t.projectId, t.environmentId, { provider: 'github', eventType: 'push', outcome: null, at: ago(3000) });
    const rej = await delivery(t.projectId, t.environmentId, { provider: 'stripe', signature: 'invalid', outcome: null, at: ago(4000) });
    const syn = await delivery(t.projectId, t.environmentId, { synthetic: true, at: ago(5000) });
    const con = await delivery(t.projectId, t.environmentId, { conflict: true, envMismatch: true, at: ago(6000) });
    await delivery(t.projectId, live, { at: ago(0) });
    const ids = (f: Partial<Parameters<typeof listDeliveries>[1]>) =>
      as(t, (tx) => listDeliveries(tx, { projectId: t.projectId, env: 'test', limit: 100, ...f })).then((p) => p.items.map((d) => d.deliveryId).sort());
    expect(await ids({})).toEqual([ok, bad, run, rej, syn, con].sort());
    expect(await ids({ provider: 'github' })).toEqual([run]);
    expect(await ids({ eventType: 'charge.failed' })).toEqual([bad]);
    expect(await ids({ outcome: 'failed' })).toEqual([bad]);
    expect(await ids({ outcome: 'in_progress' })).toEqual([run]); // rejected (invalid signature) is NOT "in progress"
    expect(await ids({ signature: 'invalid' })).toEqual([rej]);
    expect(await ids({ synthetic: true })).toEqual([syn]);
    expect(await ids({ synthetic: false })).toEqual([ok, bad, run, rej, con].sort());
    expect(await ids({ conflict: true })).toEqual([con]);
    expect(await ids({ envMismatch: true })).toEqual([con]);
    expect(await ids({ provider: 'stripe', outcome: 'processed' })).toEqual([ok, syn, con].sort());
    expect(await ids({ provider: 'stripe', outcome: 'processed', synthetic: false, conflict: false })).toEqual([ok]);
    expect((await as(t, (tx) => listDeliveries(tx, { projectId: t.projectId, env: 'live', limit: 100 }))).items).toHaveLength(1);
  });

  it("another user's project is not_found; another project of the same owner holds none of these rows", async () => {
    const [a, b] = [await tenant(), await tenant()];
    const other = await secondProject(a);
    const id = await delivery(a.projectId, a.environmentId, { eventId: 'evt_1' });
    await expect(as(b, (tx) => listDeliveries(tx, { projectId: a.projectId, env: 'test', limit: 50 }))).rejects.toMatchObject({ code: 'not_found' });
    expect((await as(a, (tx) => listDeliveries(tx, { projectId: other.projectId, env: 'test', limit: 50 }))).items).toEqual([]);
    await expect(as(b, (tx) => getDelivery(tx, a.projectId, 'test', id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(a, (tx) => getDelivery(tx, other.projectId, 'test', id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(a, (tx) => getDelivery(tx, a.projectId, 'live', id))).rejects.toMatchObject({ code: 'not_found' }); // wrong environment
  });

  it('detail: calls in order, linked incidents, related deliveries ONLY for a valid signature and only valid siblings (I5)', async () => {
    const t = await tenant();
    const main = await delivery(t.projectId, t.environmentId, { eventId: 'evt_9', signature: 'valid', outcome: 'failed', at: ago(1000) });
    const redelivery = await delivery(t.projectId, t.environmentId, { eventId: 'evt_9', signature: 'valid', outcome: 'processed', at: ago(500) });
    await delivery(t.projectId, t.environmentId, { eventId: 'evt_9', signature: 'invalid', outcome: null, at: ago(400) }); // forged: must not correlate
    await delivery(t.projectId, t.environmentId, { eventId: 'evt_other', signature: 'valid' });
    for (const seq of [2, 0, 1]) {
      await q(`INSERT INTO delivery_calls (project_id, environment_id, delivery_id, seq, method, host, status, ms, timeout_set, outcome, canon) VALUES ($1, $2, $3, $4, 'GET', 'api.example.com', 200, 12, true, 'ok', 'c')`,
        [t.projectId, t.environmentId, main, seq]);
    }
    const inc = await incident(t.projectId, t.environmentId, { kind: 'failed' });
    await q(`INSERT INTO incident_links (incident_id, project_id, environment_id, kind, link_key, provider, delivery_id) VALUES ($1, $2, $3, 'failed', 'k', 'stripe', $4)`, [inc, t.projectId, t.environmentId, main]);

    const d = await as(t, (tx) => getDelivery(tx, t.projectId, 'test', main));
    expect(d.calls.map((c) => c.seq)).toEqual([0, 1, 2]);
    expect(d.related.map((r) => r.deliveryId)).toEqual([redelivery]);
    expect(d.incidents).toEqual([{ id: inc, kind: 'failed', status: 'open', severity: 'high' }]);

    const forged = await q<{ delivery_id: string }>("SELECT delivery_id FROM deliveries WHERE signature = 'invalid' AND environment_id = $1", [t.environmentId]);
    const f = await as(t, (tx) => getDelivery(tx, t.projectId, 'test', forged[0]?.delivery_id ?? ''));
    expect(f.related).toEqual([]);
  });
});

describe('overview + setup + monitor history', () => {
  it('overview: a paused monitor is neither up nor down, whatever it last saw', async () => {
    const t = await tenant();
    for (const [name, enabled, state] of [['paused up', false, 'up'], ['paused down', false, 'down'], ['running', true, 'up']] as const) {
      await q(`INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, assertions, fail_threshold, recover_threshold, enabled, next_run_at, state)
               VALUES ($1, $2, $3, 'https://example.com/', 'example.com', 300, 10000, '[{"from":200,"to":299}]', '[]', 2, 2, $4, now(), $5)`, [t.projectId, t.environmentId, name, enabled, state]);
    }
    const o = await as(t, (tx) => getOverview(tx, { projectId: t.projectId, env: 'test', now: NOW }));
    expect(o.monitors.byState).toEqual({ up: 1 });
    expect(o.monitors.down).toEqual([]);
  });

  it('overview: real traffic only (synthetic out), 24h ⊂ 7d, incidents/monitors/sdk/usage scoped to the environment', async () => {
    const t = await tenant();
    const live = await envId(t.projectId, 'live');
    await delivery(t.projectId, t.environmentId, { outcome: 'processed', at: ago(1 * H) });
    await delivery(t.projectId, t.environmentId, { outcome: 'processed', at: ago(2 * H) });
    await delivery(t.projectId, t.environmentId, { outcome: 'failed', at: ago(3 * H) });
    await delivery(t.projectId, t.environmentId, { outcome: 'skipped_duplicate', at: ago(4 * H) });
    await delivery(t.projectId, t.environmentId, { outcome: null, at: ago(5 * H) }); // in progress
    await delivery(t.projectId, t.environmentId, { signature: 'invalid', outcome: null, at: ago(6 * H) }); // rejected
    await delivery(t.projectId, t.environmentId, { outcome: 'processed', at: ago(48 * H) }); // 7d only
    await delivery(t.projectId, t.environmentId, { outcome: 'processed', at: ago(10 * 24 * H) }); // outside
    await delivery(t.projectId, t.environmentId, { synthetic: true, outcome: 'processed', at: ago(1 * H) });
    await delivery(t.projectId, live, { outcome: 'failed', at: ago(1 * H) });
    await incident(t.projectId, t.environmentId, { severity: 'high' });
    await incident(t.projectId, t.environmentId, { severity: 'low', status: 'acknowledged' });
    await incident(t.projectId, t.environmentId, { severity: 'high', status: 'resolved' });
    await incident(t.projectId, live, { severity: 'medium' });
    await q(`INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, assertions, fail_threshold, recover_threshold, enabled, next_run_at, state, last_checked_at, last_error_code)
             VALUES ($1, $2, 'Health', 'https://example.com/', 'example.com', 300, 10000, '[{"from":200,"to":299}]', '[]', 2, 2, true, now(), 'down', $3, 'timeout')`, [t.projectId, t.environmentId, ago(H)]);
    const sdk = (dropped: number, retried: number, updated: string) =>
      q('INSERT INTO sdk_health (project_id, environment_id, sdk_instance, dropped, retried, updated_at) VALUES ($1, $2, $3, $4, $5, $6)', [t.projectId, t.environmentId, randomUUID(), dropped, retried, updated]);
    await sdk(3, 1, ago(H));
    await sdk(4, 0, ago(2 * H));
    await sdk(99, 99, ago(48 * H)); // stale instance: not counted
    await q('INSERT INTO daily_usage (project_id, day, deliveries, stripped_fields, rejected_records, quota_hits) VALUES ($1, $2, 7, 2, 1, 3)', [t.projectId, '2026-12-10']);

    const o = await as(t, (tx) => getOverview(tx, { projectId: t.projectId, env: 'test', now: NOW }));
    expect(o.last24h).toEqual({ total: 6, processed: 2, failed: 1, duplicate: 1, inProgress: 1, rejected: 1 });
    expect(o.last7d).toEqual({ total: 7, processed: 3, failed: 1, duplicate: 1, inProgress: 1, rejected: 1 });
    expect(o.openIncidents).toEqual({ total: 2, bySeverity: { low: 1, medium: 0, high: 1 } });
    expect(o.monitors.byState).toEqual({ down: 1 });
    expect(o.monitors.down).toMatchObject([{ name: 'Health', lastErrorCode: 'timeout' }]);
    expect(o.sdk).toMatchObject({ instances: 2, dropped: 7, retried: 1 });
    expect(o.usageToday).toEqual({ deliveries: 7, strippedFields: 2, rejectedRecords: 1, quotaHits: 3, eventTypeOverflow: 0 });
    const lv = await as(t, (tx) => getOverview(tx, { projectId: t.projectId, env: 'live', now: NOW }));
    expect(lv.last24h.failed).toBe(1);
    expect(lv.openIncidents.total).toBe(1);
  });

  it('overview on an empty environment: zeros, no nulls where numbers belong', async () => {
    const t = await tenant();
    const o = await as(t, (tx) => getOverview(tx, { projectId: t.projectId, env: 'test', now: NOW }));
    expect(o.last24h).toEqual({ total: 0, processed: 0, failed: 0, duplicate: 0, inProgress: 0, rejected: 0 });
    expect(o.openIncidents.total).toBe(0);
    expect(o.sdk).toEqual({ instances: 0, dropped: 0, retried: 0, lastReportAt: null });
    expect(o.usageToday.deliveries).toBe(0);
  });

  it('overview/setup of another user\'s project → not_found (same as an unknown project)', async () => {
    const [a, b] = [await tenant(), await tenant()];
    await delivery(a.projectId, a.environmentId);
    await expect(as(b, (tx) => getOverview(tx, { projectId: a.projectId, env: 'test', now: NOW }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(b, (tx) => getSetupStatus(tx, { projectId: a.projectId, env: 'test' }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('setup status: key use, first test event vs first real event, sdk instances; revoked keys do not count', async () => {
    const t = await tenant();
    const empty = await as(t, (tx) => getSetupStatus(tx, { projectId: t.projectId, env: 'test' }));
    expect(empty).toMatchObject({ activeKeys: 1, firstTestEventAt: null, firstEventAt: null, lastEventAt: null, sdk: { instances: 0, lastReportAt: null, version: null, runtime: null } });
    await q('UPDATE api_keys SET last_used_at = $2 WHERE environment_id = $1', [t.environmentId, ago(H)]);
    await delivery(t.projectId, t.environmentId, { synthetic: true, at: ago(3 * H) });
    await delivery(t.projectId, t.environmentId, { at: ago(2 * H) });
    await delivery(t.projectId, t.environmentId, { at: ago(1 * H) });
    await q("UPDATE deliveries SET sdk_version = '1.2.3', sdk_runtime = 'node' WHERE environment_id = $1 AND first_received_at = $2", [t.environmentId, ago(H)]);
    await q('INSERT INTO sdk_health (project_id, environment_id, sdk_instance, dropped, retried, updated_at) VALUES ($1, $2, $3, 0, 0, $4)', [t.projectId, t.environmentId, randomUUID(), ago(H)]);
    const s = await as(t, (tx) => getSetupStatus(tx, { projectId: t.projectId, env: 'test' }));
    expect(s.keyLastUsedAt?.toISOString()).toBe(ago(H));
    expect(s.firstTestEventAt?.toISOString()).toBe(ago(3 * H));
    expect(s.firstEventAt?.toISOString()).toBe(ago(2 * H));
    expect(s.lastEventAt?.toISOString()).toBe(ago(1 * H));
    expect(s.sdk).toMatchObject({ instances: 1, version: '1.2.3', runtime: 'node' });
    await q('UPDATE api_keys SET revoked_at = now() WHERE environment_id = $1', [t.environmentId]);
    expect((await as(t, (tx) => getSetupStatus(tx, { projectId: t.projectId, env: 'test' }))).activeKeys).toBe(0);
  });

  it('monitor history: keyset paged with microsecond ties; a monitor of another project (same owner) or user → not_found', async () => {
    const [a, b] = [await tenant(), await tenant()];
    const other = await secondProject(a);
    const m = (await q<{ id: string }>(
      `INSERT INTO monitors (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, assertions, fail_threshold, recover_threshold, enabled, next_run_at)
       VALUES ($1, $2, 'M', 'https://example.com/', 'example.com', 300, 10000, '[{"from":200,"to":299}]', '[]', 2, 2, true, now()) RETURNING id`, [a.projectId, a.environmentId]))[0]?.id ?? '';
    const ids: string[] = [];
    for (const at of ['2026-12-10 11:00:00.000003+00', '2026-12-10 11:00:00.000002+00', '2026-12-10 11:00:00.000001+00', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00', '2026-12-10 09:00:00+00']) {
      const id = randomUUID();
      ids.push(id);
      await q(`INSERT INTO monitor_checks (id, monitor_id, project_id, environment_id, checked_at, class, status, ms, assertions) VALUES ($1, $2, $3, $4, $5, 'pass', 200, 10, '[{"i":0,"ok":true}]')`, [id, m, a.projectId, a.environmentId, at]);
    }
    const pages = await drain((after) => as(a, (tx) => listMonitorChecks(tx, { projectId: a.projectId, monitorId: m, after, limit: 2 })));
    expect(pages.map((p) => p.length)).toEqual([2, 2, 2]);
    expect([...pages.flat().map((c) => c.id)].sort()).toEqual([...ids].sort());
    expect(pages[0]?.map((c) => c.id)).toEqual([ids[0], ids[1]]);
    await expect(as(a, (tx) => listMonitorChecks(tx, { projectId: other.projectId, monitorId: m, limit: 5 }))).rejects.toMatchObject({ code: 'not_found' });
    await expect(as(b, (tx) => listMonitorChecks(tx, { projectId: a.projectId, monitorId: m, limit: 5 }))).rejects.toMatchObject({ code: 'not_found' });
  });
});
