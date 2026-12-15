import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor, withUserTx, type MonitorConfig, type Pool } from '@signal/db';
import { createTestDatabase, createTestTenant, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseMonitorWorkerConfig, parseWorkerConfig } from '@signal/shared';
import { runCoreTick, runMonitorTick } from '../src/tick';
import { ingest, rec, uuid, verifiedRun, type Env } from './helpers';

// One-shot ticks (serverless hosting) against a real Postgres: same work as the long-running processes, then they return.

let db: TestDatabase;
let env: Env;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
  env = { db, api, worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
});
afterAll(async () => {
  await db.drop();
});

const silent = createLogger({ level: 'silent', name: 'test' });
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;
const coreConfig = () => parseWorkerConfig({ APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://localhost/x', TICK_BUDGET_MS: '15000', SHUTDOWN_TIMEOUT_MS: '3000' });

describe('core tick', () => {
  it('detects a failed delivery, flags the stuck one as incomplete, writes its heartbeat, then returns', async () => {
    const t = await createTestTenant(env.api);
    const now = new Date();
    await ingest(env, t, verifiedRun(uuid(), 'evt_tick', 'failed'), now);
    await ingest(env, t, [rec.start(uuid())], new Date(now.getTime() - 3_600_000)); // stuck for 1 h

    const r = await runCoreTick({ config: coreConfig(), pool: env.worker, logger: silent });

    expect(r.jobsStarted).toBeGreaterThanOrEqual(1);
    expect(r.upkeepFailures).toBe(0);
    expect(r.elapsedMs).toBeLessThan(15_000);
    const kinds = (await q<{ kind: string }>('SELECT kind FROM incidents WHERE environment_id = $1', [t.environmentId])).map((x) => x.kind).sort();
    expect(kinds).toEqual(['failed', 'incomplete']);
    expect((await q<{ status: string }>("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'detect'", [t.projectId])).map((x) => x.status)).toContain('done');
    expect(await q("SELECT 1 FROM worker_heartbeats WHERE kind = 'core'")).toHaveLength(1);
  });

  it('two ticks at once never run the same job twice; a repeat tick changes nothing', async () => {
    const t = await createTestTenant(env.api);
    await ingest(env, t, verifiedRun(uuid(), 'evt_twice', 'failed'));
    const [a, b] = await Promise.all([
      runCoreTick({ config: coreConfig(), pool: env.worker, logger: silent }),
      runCoreTick({ config: coreConfig(), pool: env.worker, logger: silent }),
    ]);
    expect(a.upkeepFailures + b.upkeepFailures).toBe(0);
    expect(await q('SELECT 1 FROM incidents WHERE environment_id = $1', [t.environmentId])).toHaveLength(1);
    const before = await q('SELECT id, status, attempts FROM jobs WHERE project_id = $1 ORDER BY id', [t.projectId]);
    const again = await runCoreTick({ config: coreConfig(), pool: env.worker, logger: silent });
    expect(again.jobsStarted).toBe(0);
    expect(await q('SELECT id, status, attempts FROM jobs WHERE project_id = $1 ORDER BY id', [t.projectId])).toEqual(before);
  });
});

async function target(): Promise<{ server: Server; port: number; status: (n: number) => void }> {
  let code = 200;
  const server = createServer((_req, res) => { res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: code === 200 })); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, port: (server.address() as { port: number }).port, status: (n) => { code = n; } };
}

describe('monitor tick', () => {
  it('checks a due monitor once, records it, and returns; the next tick (nothing due) starts nothing', async () => {
    const tgt = await target();
    try {
      const t = await createTestTenant(api, 'live');
      await q('DELETE FROM monitors'); // claim is cross-project: start from an empty table
      const url = `http://127.0.0.1:${tgt.port}/health`;
      const cfg: MonitorConfig = {
        name: 'tick', url, host: '127.0.0.1', intervalSeconds: 60, timeoutMs: 3000, expectedStatus: [{ from: 200, to: 299 }], latencyThresholdMs: null,
        assertions: [{ path: 'ok', op: 'eq', value: true }], failThreshold: 1, recoverThreshold: 1, enabled: true,
      };
      const m = await withUserTx(api, t.userId, (tx) => createMonitor(tx, { projectId: t.projectId, env: 'live', config: cfg, maxMonitors: 50, now: new Date() }));
      const config = parseMonitorWorkerConfig({
        APP_ENV: 'test', MONITOR_DATABASE_URL: 'postgres://localhost/x', ALLOW_PRIVATE_TARGETS: 'true', MONITOR_ALLOWED_PORTS: String(tgt.port),
        MONITOR_BLOCK_DELAY_MS: '0', TICK_BUDGET_MS: '15000', SHUTDOWN_TIMEOUT_MS: '3000',
      });
      const pool = db.poolAs('worker_monitor');

      const first = await runMonitorTick({ config, pool, logger: silent });
      expect(first.checksStarted).toBe(1);
      expect((await q<{ class: string; status: number }>('SELECT class, status FROM monitor_checks WHERE monitor_id = $1', [m.id]))[0]).toMatchObject({ class: 'pass', status: 200 });
      expect(await q("SELECT 1 FROM worker_heartbeats WHERE kind = 'monitor'")).toHaveLength(1);

      const second = await runMonitorTick({ config, pool, logger: silent });
      expect(second.checksStarted).toBe(0); // next run is one interval away: no catch-up burst
      expect(await q('SELECT 1 FROM monitor_checks WHERE monitor_id = $1', [m.id])).toHaveLength(1);
    } finally {
      tgt.server.close();
    }
  }, 60_000);
});
