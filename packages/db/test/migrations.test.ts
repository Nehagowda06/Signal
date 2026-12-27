import { readFileSync, existsSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { checkReady, expectedMigrationNames, MIGRATIONS_DIR } from '../src';
import { createTestDatabase, type TestDatabase } from '../src/testing';

const dbs: TestDatabase[] = [];
async function fresh(): Promise<TestDatabase> {
  const db = await createTestDatabase({ migrate: false });
  dbs.push(db);
  return db;
}
afterAll(async () => {
  await Promise.all(dbs.map((d) => d.drop()));
});

async function applied(db: TestDatabase): Promise<string[]> {
  const r = await db.admin.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY name');
  return r.rows.map((x) => x.name);
}

describe('migrations', () => {
  it('zero → head, then re-run is a no-op', async () => {
    const db = await fresh();
    await db.migrate();
    expect(await applied(db)).toEqual(expectedMigrationNames());
    await db.migrate();
    expect(await applied(db)).toEqual(expectedMigrationNames());
  }, 180_000); // waits for the server-wide migration lock while other files migrate

  it('concurrent runners converge (advisory lock)', async () => {
    const db = await fresh();
    await db.migrate({ parallel: 3 });
    expect(await applied(db)).toEqual(expectedMigrationNames());
  }, 180_000); // waits for the server-wide migration lock while other files migrate

  // For each migration k: apply 0..k-1, load fixtures/<k>.sql (old-shape data) if present, migrate to head.
  it('populated fixture → head, for every step', async () => {
    const names = expectedMigrationNames();
    for (const [k, name] of names.entries()) {
      const db = await fresh();
      if (k > 0) await db.migrate({ count: k });
      const fixture = `${MIGRATIONS_DIR}/../fixtures/${name}.sql`;
      if (existsSync(fixture)) await db.admin.query(readFileSync(fixture, 'utf8'));
      await db.migrate();
      expect(await applied(db)).toEqual(names);
    }
  }, 180_000); // one fresh database per step: the run time grows with every migration

  it('readiness: not ready before migrate, ready at head', async () => {
    const db = await fresh();
    expect(await checkReady(db.admin)).toMatchObject({ ok: false, reason: 'migrations_behind' });
    await db.migrate();
    expect(await checkReady(db.admin)).toEqual({ ok: true });
  });
});

describe('roles', () => {
  it('app roles are non-owner, non-super, no BYPASSRLS, with timeouts', async () => {
    const db = await fresh();
    await db.migrate();
    const r = await db.admin.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolcanlogin: boolean; rolconfig: string[] }>(
      "SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin, rolconfig FROM pg_roles WHERE rolname IN ('api','worker_core','worker_monitor') ORDER BY rolname",
    );
    expect(r.rows.map((x) => x.rolname)).toEqual(['api', 'worker_core', 'worker_monitor']);
    for (const row of r.rows) {
      expect([row.rolsuper, row.rolbypassrls, row.rolcreatedb, row.rolcreaterole]).toEqual([false, false, false, false]);
      expect(row.rolcanlogin).toBe(true);
      expect(row.rolconfig.some((c) => c.startsWith('statement_timeout='))).toBe(true);
      expect(row.rolconfig.some((c) => c.startsWith('lock_timeout='))).toBe(true);
      expect(row.rolconfig.some((c) => c.startsWith('idle_in_transaction_session_timeout='))).toBe(true);
    }
  });

  it('narrow grants: api reads pgmigrations only; monitor reads nothing; nobody creates', async () => {
    const db = await fresh();
    await db.migrate();
    const api = db.poolAs('api');
    expect((await api.query('SELECT 1 FROM pgmigrations')).rowCount).toBeGreaterThan(0);
    await expect(api.query('CREATE TABLE x (a int)')).rejects.toMatchObject({ code: '42501' });
    await expect(db.poolAs('worker_monitor').query('SELECT 1 FROM pgmigrations')).rejects.toMatchObject({ code: '42501' });
    const owner = await db.admin.query<{ tableowner: string }>("SELECT tableowner FROM pg_tables WHERE tablename = 'pgmigrations'");
    expect(['api', 'worker_core', 'worker_monitor']).not.toContain(owner.rows[0]?.tableowner);
    expect(db.poolErrors).toEqual([]);
  });
});

describe('supabase hardening (migration 3)', () => {
  it('api/worker_core still read pgmigrations when RLS is auto-enabled on it (ensure_rls)', async () => {
    const db = await fresh();
    await db.migrate();
    await db.admin.query('ALTER TABLE pgmigrations ENABLE ROW LEVEL SECURITY');
    expect(await checkReady(db.poolAs('api'))).toEqual({ ok: true });
    expect(await checkReady(db.poolAs('worker_core'))).toEqual({ ok: true });
    await expect(db.poolAs('worker_monitor').query('SELECT 1 FROM pgmigrations')).rejects.toMatchObject({ code: '42501' });
  });

  it('Data API roles (anon/authenticated/service_role) get nothing, even with Supabase-style default grants', async () => {
    const db = await fresh();
    await db.withClusterLock(async () => {
      for (const r of ['anon', 'authenticated', 'service_role']) {
        await db.admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN CREATE ROLE ${r} NOLOGIN; END IF; END $$`);
      }
    });
    // Simulate Supabase: new public tables are granted to the Data API roles by default.
    await db.admin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role');
    await db.migrate();
    const r = await db.admin.query<{ role: string; tbl: string; priv: string; ok: boolean }>(
      `SELECT r AS role, t AS tbl, p AS priv, has_table_privilege(r, 'public.' || t, p) AS ok
       FROM unnest(ARRAY['anon','authenticated','service_role']) r,
            unnest(ARRAY['users','audit_log','pgmigrations']) t,
            unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p`,
    );
    expect(r.rows.filter((x) => x.ok)).toEqual([]);
  });
});

describe('global tables under RLS (migration 9)', () => {
  it('Supabase ensure_rls: api inserts, worker_core reads, everyone else (and every other verb) is denied', async () => {
    const db = await fresh();
    await db.migrate();
    const api = db.poolAs('api');
    const core = db.poolAs('worker_core');
    const mon = db.poolAs('worker_monitor');
    await api.query("INSERT INTO inbound_webhook_events (provider, event_id, received_at) VALUES ('resend', 'evt_1', now())");
    await api.query("INSERT INTO email_suppressions (email, reason) VALUES ('a@example.com', 'bounce')");
    expect((await core.query('SELECT email FROM email_suppressions')).rows).toEqual([{ email: 'a@example.com' }]);
    expect((await api.query("SELECT is_email_suppressed('A@Example.com') AS s")).rows).toEqual([{ s: true }]); // SECURITY DEFINER path
    await expect(api.query('SELECT 1 FROM email_suppressions')).rejects.toMatchObject({ code: '42501' }); // no SELECT grant for api
    await expect(api.query('SELECT 1 FROM inbound_webhook_events')).rejects.toMatchObject({ code: '42501' });
    await expect(core.query("INSERT INTO email_suppressions (email, reason) VALUES ('b@example.com', 'bounce')")).rejects.toMatchObject({ code: '42501' });
    await expect(core.query('SELECT 1 FROM inbound_webhook_events')).rejects.toMatchObject({ code: '42501' });
    await expect(mon.query('SELECT 1 FROM email_suppressions')).rejects.toMatchObject({ code: '42501' });
    await expect(api.query("UPDATE email_suppressions SET reason = 'complaint'")).rejects.toMatchObject({ code: '42501' });
    await expect(api.query('DELETE FROM email_suppressions')).rejects.toMatchObject({ code: '42501' });
  });

  it('every public table with RLS enabled has at least one policy (default-deny by accident = bug on Supabase)', async () => {
    const db = await fresh();
    await db.migrate();
    const r = await db.admin.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
         AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)`,
    );
    expect(r.rows).toEqual([]);
  });

  it('and with the event trigger simulated, a NEW table in a later migration would be caught by that rule', async () => {
    const db = await fresh();
    await db.migrate();
    await db.admin.query('CREATE TABLE zz_new (id int); ALTER TABLE zz_new ENABLE ROW LEVEL SECURITY');
    const r = await db.admin.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
         AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)`,
    );
    expect(r.rows).toEqual([{ relname: 'zz_new' }]);
  });
});
