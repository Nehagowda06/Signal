-- Up Migration
-- P1.11: stored readiness results (one row per environment and check). Expand-only. Counts and timestamps only.
CREATE TABLE readiness_results (
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  environment_id uuid NOT NULL,
  check_id       text NOT NULL,
  status         text NOT NULL,
  evidence       jsonb NOT NULL,
  checked_at     timestamptz NOT NULL,
  PRIMARY KEY (environment_id, check_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT readiness_check_id CHECK (check_id ~ '^[a-z][a-z_]{0,39}$'),
  CONSTRAINT readiness_status CHECK (status IN ('pass', 'fail', 'unknown')),
  CONSTRAINT readiness_evidence CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 1024)
);

ALTER TABLE readiness_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE readiness_results FORCE ROW LEVEL SECURITY;
CREATE POLICY readiness_owner_select ON readiness_results FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY readiness_owner_insert ON readiness_results FOR INSERT TO api
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY readiness_owner_update ON readiness_results FOR UPDATE TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY readiness_worker_select ON readiness_results FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY readiness_worker_insert ON readiness_results FOR INSERT TO worker_core WITH CHECK (project_id = app_project_id());
CREATE POLICY readiness_worker_update ON readiness_results FOR UPDATE TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT, UPDATE ON readiness_results TO api, worker_core;

-- The worker's evaluation also reads the connection check time of its ctx project.
CREATE POLICY env_pings_worker_select ON env_pings FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT ON env_pings TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.readiness_results FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
REVOKE SELECT ON env_pings FROM worker_core;
DROP POLICY env_pings_worker_select ON env_pings;
DROP TABLE readiness_results;
