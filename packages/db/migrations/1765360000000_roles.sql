-- Up Migration
-- Roles api / worker_core / worker_monitor. "migrator" = whichever role runs migrations (owner of objects).
-- Roles are cluster-global. Concurrent runs on ONE db are serialized by node-pg-migrate's lock; across
-- DBs of one cluster (test harness) callers serialize via migrateTestDb (advisory locks are per-database).
-- Passwords are NOT set here: ops set them out-of-band (no secrets in migrations).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['api', 'worker_core', 'worker_monitor'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT', r);
    END IF;
  END LOOP;
END $$;

-- Timeouts per role (defaults for new sessions).
ALTER ROLE api SET statement_timeout = '5s';
ALTER ROLE api SET lock_timeout = '2s';
ALTER ROLE api SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE worker_core SET statement_timeout = '30s';
ALTER ROLE worker_core SET lock_timeout = '5s';
ALTER ROLE worker_core SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE worker_monitor SET statement_timeout = '10s';
ALTER ROLE worker_monitor SET lock_timeout = '2s';
ALTER ROLE worker_monitor SET idle_in_transaction_session_timeout = '15s';

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO api, worker_core, worker_monitor;
-- /readyz (api) + worker_core health read migration state. Monitor worker: no access.
GRANT SELECT ON public.pgmigrations TO api, worker_core;

-- Down Migration
REVOKE SELECT ON public.pgmigrations FROM api, worker_core;
REVOKE USAGE ON SCHEMA public FROM api, worker_core, worker_monitor;
-- Roles kept on purpose: cluster-global, may serve other databases.
