import { randomBytes, randomUUID } from 'node:crypto';
import { generateApiKey, hashApiKey } from '@signal/shared';
import pg from 'pg';
import { authenticateApiKey, createApiKey, type KeyIdentity } from './keys';
import { createProject } from './projects';
import { ensureUser, withUserTx } from './users';
import { runMigrations } from './migrate';
import { assertSafeDb } from './safe-db';

export type DbRole = 'api' | 'worker_core' | 'worker_monitor';

export interface TestDatabase {
  name: string;
  /** Superuser (test harness) URL of the per-suite database. */
  url: string;
  /** Superuser pool. */
  admin: pg.Pool;
  /** Pool whose sessions run as a least-privilege app role (SET ROLE via connection option). */
  poolAs(role: DbRole): pg.Pool;
  /** Idle-client errors seen on any pool. */
  poolErrors: Error[];
  /** Migrate (up) under a cluster-wide lock: roles are cluster-global, suites run in parallel. */
  migrate(opts?: { count?: number; parallel?: number }): Promise<void>;
  /** Run fn while holding the cluster-wide lock (cluster-global objects: roles, default privileges). */
  withClusterLock<T>(fn: () => Promise<T>): Promise<T>;
  drop(): Promise<void>;
}

/** Per-suite ephemeral DB on a throwaway Postgres. Refuses non-local hosts (assertSafeDb). */
export async function createTestDatabase(opts: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('TEST_DATABASE_ADMIN_URL unset: run via vitest globalSetup (Testcontainers) or point at local throwaway Postgres');
  const extra = (process.env.TEST_DATABASE_EXTRA_HOSTS ?? '').split(',').filter((h) => h !== '');
  assertSafeDb(adminUrl, { appEnv: 'test', allowedHosts: ['localhost', '127.0.0.1', '::1', ...extra] });

  const poolErrors: Error[] = [];
  const track = (p: pg.Pool): pg.Pool => p.on('error', (e) => poolErrors.push(e));
  const name = `signal_test_${randomBytes(6).toString('hex')}`;
  const serverPool = track(new pg.Pool({ connectionString: adminUrl, max: 2 }));
  // template0: nobody connects to it, so parallel suites do not collide on template1.
  await serverPool.query(`CREATE DATABASE "${name}" TEMPLATE template0`);

  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const url = u.toString();
  const admin = track(new pg.Pool({ connectionString: url, max: 4 }));
  // One pool per role: a new pool per call piles up connections past Postgres max_connections across parallel suites.
  const rolePools = new Map<DbRole, pg.Pool>();
  // Advisory locks are per-database → lock on the server DB connection all suites share.
  async function withClusterLock<T>(fn: () => Promise<T>): Promise<T> {
    const lockClient = await serverPool.connect();
    try {
      await lockClient.query('SELECT pg_advisory_lock(727001)');
      return await fn();
    } finally {
      try {
        await lockClient.query('SELECT pg_advisory_unlock(727001)');
      } finally {
        lockClient.release();
      }
    }
  }
  async function migrate(o: { count?: number; parallel?: number } = {}): Promise<void> {
    const { parallel = 1, ...rest } = o;
    await withClusterLock(async () => {
      await Promise.all(Array.from({ length: parallel }, () => runMigrations(url, rest)));
    });
  }
  if (opts.migrate ?? true) await migrate();

  return {
    name,
    url,
    admin,
    poolErrors,
    migrate,
    withClusterLock,
    poolAs(role) {
      let p = rolePools.get(role);
      if (!p) {
        p = track(new pg.Pool({ connectionString: url, max: 4, options: `-c role=${role}` }));
        rolePools.set(role, p);
      }
      return p;
    },
    async drop() {
      await Promise.all([admin.end(), ...[...rolePools.values()].map((p) => p.end())]);
      await serverPool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await serverPool.end();
    },
  };
}

/** Test tenant: user + project (+ test/live envs) + one API key of `env` → ingest identity. `api` = pool as role api. */
export async function createTestTenant(api: pg.Pool, env: 'test' | 'live' = 'test'): Promise<KeyIdentity & { userId: string }> {
  const userId = randomUUID();
  await ensureUser(api, { userId, email: null });
  const p = await withUserTx(api, userId, (tx) => createProject(tx, { name: 'p', workflow: 'supabase', maxProjects: 5 }));
  const k = generateApiKey(env);
  await withUserTx(api, userId, async (tx) => createApiKey(tx, { projectId: p.id, env, label: 'k', prefix: k.prefix, hash: await hashApiKey(k.raw) }));
  const id = await authenticateApiKey(api, k.raw);
  if (!id) throw new Error('test tenant: key auth failed');
  return { ...id, userId };
}
