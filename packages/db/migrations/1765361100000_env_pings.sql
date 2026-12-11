-- Up Migration
-- P1.9: setup wizard shows "SDK reached us" (ping_seen_at). Expand-only: one new table, one row per environment.
CREATE TABLE env_pings (
  environment_id uuid PRIMARY KEY,
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  first_ping_at  timestamptz NOT NULL,
  last_ping_at   timestamptz NOT NULL,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);

ALTER TABLE env_pings ENABLE ROW LEVEL SECURITY;
ALTER TABLE env_pings FORCE ROW LEVEL SECURITY;
-- Ingest ctx (app.project_id, set only after API-key auth) writes its own project; owners read.
CREATE POLICY env_pings_ingest_insert ON env_pings FOR INSERT TO api WITH CHECK (project_id = app_project_id());
CREATE POLICY env_pings_ingest_update ON env_pings FOR UPDATE TO api
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY env_pings_select ON env_pings FOR SELECT TO api
  USING (project_id = app_project_id() OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT, INSERT, UPDATE ON env_pings TO api;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.env_pings FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE env_pings;
