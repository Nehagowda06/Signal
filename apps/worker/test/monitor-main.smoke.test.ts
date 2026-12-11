import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor, withUserTx, type MonitorConfig, type Pool } from '@signal/db';
import { createTestDatabase, createTestTenant, type TestDatabase } from '@signal/db/testing';

let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
});
afterAll(async () => {
  await db.drop();
});

// Child gets ONLY an explicit env (no inherited secrets).
const SAFE_PATH = `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`;
// node + tsx loader, one process: .bin/tsx is a shell shim that Windows cannot spawn.
const NODE_ARGS = ['--import', 'tsx'];
// Windows has no SIGTERM (kill() terminates the process), so a graceful exit 0 is only provable on POSIX.
const STOPPED = process.platform === 'win32' ? null : 0;
const MAIN = resolve(import.meta.dirname, '../src/monitor-main.ts');
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

function spawnMonitor(extraEnv: Record<string, string>): { out: () => string; exit: Promise<number | null>; kill: (s: NodeJS.Signals) => void } {
  const child = spawn(process.execPath, [...NODE_ARGS, MAIN], { env: { PATH: SAFE_PATH, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { out += d.toString(); });
  return { out: () => out, exit: once(child, 'exit').then(([code]) => code as number | null), kill: (s) => child.kill(s) };
}
const monDbUrl = (): string => {
  const u = new URL(db.url);
  u.searchParams.set('options', '-c role=worker_monitor');
  return u.toString();
};
async function target(): Promise<{ server: Server; port: number; hits: () => number; status: (n: number) => void }> {
  let code = 200;
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: code === 200 }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, port: (server.address() as { port: number }).port, hits: () => hits, status: (n) => { code = n; } };
}
async function monitorFor(url: string, o: Partial<MonitorConfig> = {}): Promise<{ id: string; projectId: string }> {
  const t = await createTestTenant(api, 'live');
  const u = new URL(url);
  const cfg: MonitorConfig = {
    name: 'smoke', url, host: u.hostname, intervalSeconds: 60, timeoutMs: 3000, expectedStatus: [{ from: 200, to: 299 }], latencyThresholdMs: null,
    assertions: [{ path: 'ok', op: 'eq', value: true }], failThreshold: 1, recoverThreshold: 1, enabled: true, ...o,
  };
  const m = await withUserTx(api, t.userId, (tx) => createMonitor(tx, { projectId: t.projectId, env: 'live', config: cfg, maxMonitors: 50, now: new Date() }));
  return { id: m.id, projectId: t.projectId };
}
async function until<T>(fn: () => Promise<T | undefined>, ms = 20_000): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}
const base = (): Record<string, string> => ({
  APP_ENV: 'test', MONITOR_DATABASE_URL: monDbUrl(), LOG_LEVEL: 'info', MONITOR_POLL_INTERVAL_MS: '100', SHUTDOWN_TIMEOUT_MS: '3000', MONITOR_BLOCK_DELAY_MS: '0',
});

describe('monitor process (real binary)', () => {
  it('boots, checks a live URL (pass → fail → down), hands off to the core queue, exits 0 on SIGTERM, logs no credentials', async () => {
    const tgt = await target();
    const m = await monitorFor(`http://127.0.0.1:${tgt.port}/health`);
    await q('DELETE FROM monitors WHERE id <> $1', [m.id]); // other tests' leftovers: claim is cross-project
    const w = spawnMonitor({ ...base(), ALLOW_PRIVATE_TARGETS: 'true', MONITOR_ALLOWED_PORTS: String(tgt.port) });
    try {
      const pass = await until(async () => (await q<{ class: string; status: number }>('SELECT class, status FROM monitor_checks WHERE monitor_id = $1', [m.id]))[0]);
      expect(pass).toMatchObject({ class: 'pass', status: 200 });
      expect((await q('SELECT state FROM monitors WHERE id = $1', [m.id]))[0]).toMatchObject({ state: 'up' }); // recoverThreshold 1
      tgt.status(500);
      await q('UPDATE monitors SET next_run_at = now() WHERE id = $1', [m.id]);
      const down = await until(async () => (await q<{ state: string }>("SELECT state FROM monitors WHERE id = $1 AND state = 'down'", [m.id]))[0]);
      expect(down).toMatchObject({ state: 'down' });
      const job = await until(async () => (await q<{ status: string }>("SELECT status FROM jobs WHERE project_id = $1 AND queue = 'monitor'", [m.projectId]))[0]);
      expect(job).toBeDefined(); // outbox row written by the same tx as the state change
      expect(await q('SELECT 1 FROM incidents WHERE project_id = $1', [m.projectId])).toHaveLength(0); // incidents belong to the core worker, not this process
    } finally {
      w.kill('SIGTERM');
      tgt.server.close();
    }
    expect(await w.exit).toBe(STOPPED);
    expect(w.out()).toContain('monitor started');
    const password = new URL(db.url).password;
    if (password !== '') expect(w.out()).not.toContain(password);
    expect(w.out()).not.toContain(db.url);
  }, 60_000);

  it('default config (no test flag): loopback target is BLOCKED, never fetched, neutral state, user still sees the check', async () => {
    const tgt = await target();
    const m = await monitorFor(`http://127.0.0.1:${tgt.port}/health`);
    await q('DELETE FROM monitors WHERE id <> $1', [m.id]);
    const w = spawnMonitor({ ...base(), MONITOR_ALLOWED_PORTS: String(tgt.port) });
    try {
      const row = await until(async () => (await q<{ class: string; error_code: string | null }>('SELECT class, error_code FROM monitor_checks WHERE monitor_id = $1', [m.id]))[0]);
      expect(row).toMatchObject({ class: 'blocked_target', error_code: 'blocked_target' });
      expect((await q('SELECT state FROM monitors WHERE id = $1', [m.id]))[0]).toMatchObject({ state: 'unknown' });
      await new Promise((r) => setTimeout(r, 300));
      expect(tgt.hits()).toBe(0); // the request never left the process
      expect(await q('SELECT 1 FROM jobs WHERE project_id = $1', [m.projectId])).toHaveLength(0); // no transition, no alert path
    } finally {
      w.kill('SIGTERM');
      tgt.server.close();
    }
    expect(await w.exit).toBe(STOPPED);
  }, 60_000);

  it('invalid config → exits non-zero, names the keys, never the values', async () => {
    const w = spawnMonitor({ APP_ENV: 'test', MONITOR_DATABASE_URL: 'not-a-url-SECRETVALUE', MONITOR_MAX_REDIRECTS: '99' });
    expect(await w.exit).not.toBe(0);
    expect(w.out()).toMatch(/MONITOR_DATABASE_URL/);
    expect(w.out()).toMatch(/MONITOR_MAX_REDIRECTS/);
    expect(w.out()).not.toContain('SECRETVALUE');
  }, 30_000);

  it('production refuses the private-target test flag (config) and needs an abuse contact URL', async () => {
    const prod = { APP_ENV: 'production', MONITOR_DATABASE_URL: 'postgres://u:p@db.example.com:5432/x' };
    const a = spawnMonitor({ ...prod, ALLOW_PRIVATE_TARGETS: 'true', MONITOR_ABUSE_URL: 'https://signal.example.com/abuse' });
    expect(await a.exit).not.toBe(0);
    expect(a.out()).toMatch(/ALLOW_PRIVATE_TARGETS/);
    const b = spawnMonitor(prod);
    expect(await b.exit).not.toBe(0);
    expect(b.out()).toMatch(/MONITOR_ABUSE_URL/);
  }, 30_000);

  it('refuses a non-allowlisted database host outside production (assertSafeDb)', async () => {
    const w = spawnMonitor({ APP_ENV: 'test', MONITOR_DATABASE_URL: 'postgres://u:p@db.prod.example.com:5432/x' });
    expect(await w.exit).not.toBe(0);
    expect(w.out()).toMatch(/not allowlisted/);
  }, 30_000);
});
