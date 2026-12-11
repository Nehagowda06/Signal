-- Up Migration
-- Found on real Supabase (verified 2026-12-10):
-- 1) event trigger `ensure_rls` auto-enables RLS on new public tables → pgmigrations (runner-created) became
--    unreadable to api/worker_core → /readyz false "migrations_behind". Policy is inert where RLS is off.
CREATE POLICY pgmigrations_read ON public.pgmigrations FOR SELECT TO api, worker_core USING (true);

-- 2) Supabase default privileges give anon/authenticated/service_role (Data API roles) rights on new public
--    tables (TRUNCATE/REFERENCES/TRIGGER seen). We never use the Data API: strip existing + future (for this
--    migrator role). Roles absent on plain Postgres → skipped. Explicit table list: do not touch foreign tables.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.pgmigrations, public.users, public.audit_log FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 3) Supabase linter 0011: trigger fn without fixed search_path. Body references no objects → empty path.
ALTER FUNCTION public.audit_log_immutable() SET search_path = '';

-- Down Migration
DROP POLICY pgmigrations_read ON public.pgmigrations;
-- Revoked privileges are not restored (they were never wanted).
