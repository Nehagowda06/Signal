import { listReadiness, runReadiness, withUserTx } from '@signal/db';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { createLogger } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectHandler, readinessHandler } from '../src/handlers';
import { processDelivery } from '../src/process';
import { createRunner } from '../src/runner';
import { at, detectCtx, ingest, NOW, rec, uuid, type Env } from './helpers';

// P1.11 end to end on real data: ingest → detect job → debounced readiness job → stored results the owner can read.

let env: Env;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await env.db.drop();
});

const WINDOW = 7 * 86_400_000;
const status = async (userId: string, projectId: string): Promise<Record<string, string>> =>
  Object.fromEntries((await withUserTx(env.api, userId, (tx) => listReadiness(tx, { projectId, env: 'live' }))).map((r) => [r.checkId, r.status]));

describe('readiness after relevant events', () => {
  it('detect jobs schedule ONE refresh per environment; the stored results reflect the evidence, test events excluded', async () => {
    const t = await createTestTenant(env.api, 'live');
    const clock = new FakeClock(NOW.toISOString());
    const [a, b, synthetic] = [uuid(), uuid(), uuid()];
    await ingest(env, t, [rec.start(a), rec.verified(a, 'evt_a', { livemode: true }), rec.finish(a, 'processed', { signature: 'valid' })], NOW);
    await ingest(env, t, [rec.start(b), rec.verified(b, 'evt_b', { livemode: true }), rec.finish(b, 'processed', { signature: 'valid' })], NOW);
    await ingest(env, t, [rec.start(synthetic, { synthetic: true }), rec.finish(synthetic, 'failed')], NOW);
    const runner = createRunner({
      pool: env.worker, clock, logger: createLogger({ level: 'silent', name: 'test' }), workerId: 'w', leaseMs: 60_000, pollIntervalMs: 10,
      shutdownTimeoutMs: 1000, backoff: { baseMs: 10, capMs: 10 },
      queues: {
        detect: { handler: detectHandler(env.worker, () => detectCtx(clock.now()), 30_000), concurrency: 2 },
        readiness: { handler: readinessHandler(env.worker, { clock, windowMs: WINDOW }), concurrency: 1 },
      },
    });
    const jobs = () => env.q<{ status: string }>("SELECT status FROM jobs WHERE queue = 'readiness' AND project_id = $1", [t.projectId]);
    const until = async (done: () => Promise<boolean>): Promise<void> => {
      for (let i = 0; i < 200 && !(await done()); i++) await new Promise((r) => setTimeout(r, 20));
      expect(await done()).toBe(true);
    };
    runner.start();
    try {
      await until(async () => (await env.q("SELECT 1 FROM jobs WHERE queue = 'detect' AND project_id = $1 AND status <> 'done'", [t.projectId])).length === 0);
      expect(await jobs()).toEqual([{ status: 'pending' }]); // debounced: three deliveries, one job, not due yet
      expect(await status(t.userId, t.projectId)).toEqual({});
      clock.advance(31_000);
      await until(async () => (await jobs()).every((j) => j.status === 'done'));
    } finally {
      await runner.stop();
    }
    expect(await status(t.userId, t.projectId)).toEqual({
      receiving_data: 'pass', signature_verified: 'pass', mode_consistent: 'pass',
      outbound_timeouts: 'unknown', outcomes_reported: 'pass', no_incomplete: 'pass', gateway_open: 'pass',
      writes_allowed: 'unknown', settings_present: 'unknown', applied_once: 'unknown',
      public_addresses: 'unknown', routes_in_time: 'unknown', cors_allows_site: 'unknown', redirects_consistent: 'unknown', sign_in_failures: 'unknown', responses_consistent: 'unknown',
    });
  });

  it('workflow B and C checks read the owner\'s own rows: redirect settings and route counts', async () => {
    const t = await createTestTenant(env.api, 'live');
    await env.q("INSERT INTO oauth_configs (project_id, environment_id, app_origin, redirect_uris, updated_at) VALUES ($1, $2, 'https://app.example.com', ARRAY['http://localhost:3000/cb'], $3)", [t.projectId, t.environmentId, NOW.toISOString()]);
    await env.q("INSERT INTO route_stats (project_id, environment_id, deploy_env, route, method, bucket, total, ok) VALUES ($1, $2, 'production', '/a', 'GET', $3, 25, 25)", [t.projectId, t.environmentId, NOW.toISOString()]);
    await env.q("INSERT INTO route_shapes (project_id, environment_id, deploy_env, route, method, status_class, family, keys, total, first_seen_at, last_seen_at) VALUES ($1, $2, 'production', '/a', 'GET', 2, 'json_other', 'a:string', 1, $3, $3)", [t.projectId, t.environmentId, NOW.toISOString()]);
    const run = await withUserTx(env.api, t.userId, (tx) => runReadiness(tx, { projectId: t.projectId, env: 'live', now: at(1000), windowMs: WINDOW }));
    expect(Object.fromEntries(run.map((r) => [r.checkId, r.status]))).toMatchObject({ redirects_consistent: 'fail', routes_in_time: 'pass', sign_in_failures: 'pass', responses_consistent: 'pass' });
  });

  it('on demand: rejected signature fails the check; another user reads nothing; older data leaves the window', async () => {
    const t = await createTestTenant(env.api, 'live');
    const other = await createTestTenant(env.api, 'live');
    const d = uuid();
    await ingest(env, t, [rec.start(d), rec.reject(d)], NOW);
    const run = (now: Date) => withUserTx(env.api, t.userId, (tx) => runReadiness(tx, { projectId: t.projectId, env: 'live', now, windowMs: WINDOW }));
    expect((await run(at(1000))).find((r) => r.checkId === 'signature_verified')).toMatchObject({ status: 'fail', evidence: { rejected: 1 } });
    expect(await status(other.userId, t.projectId).catch((e: unknown) => (e as { code: string }).code)).toBe('not_found');
    expect((await run(at(WINDOW + 60_000))).find((r) => r.checkId === 'signature_verified')?.status).toBe('unknown');
    expect(await status(t.userId, t.projectId)).toMatchObject({ signature_verified: 'unknown' });
  });

  it('a database write that changed no row is found in the stored incident and fails the write check', async () => {
    const t = await createTestTenant(env.api, 'live');
    const d = uuid();
    await ingest(env, t, [
      rec.start(d), rec.verified(d, 'evt_rls', { livemode: true }),
      rec.finish(d, 'failed', { signature: 'valid', steps: [{ name: 'apply_payment', ok: false, ms: 5, rows: 0, code: 'db_zero_rows' }] }),
    ], NOW);
    await processDelivery(env.worker, { projectId: t.projectId, environmentId: t.environmentId, deliveryId: d, ctx: detectCtx() });
    const checks = await withUserTx(env.api, t.userId, (tx) => runReadiness(tx, { projectId: t.projectId, env: 'live', now: at(1000), windowMs: WINDOW }));
    expect(checks.find((r) => r.checkId === 'writes_allowed')).toMatchObject({ status: 'fail', evidence: { blocked: 1 } });
  });
});
