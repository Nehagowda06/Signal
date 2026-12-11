-- Up Migration
-- Tenant ctx GUCs (transaction-local, set only by packages/db after verification):
--   app.user_id    dashboard: verified Supabase sub
--   app.project_id ingest: project of an already-authenticated API key
--   app.key_hash   API-key lookup: hex sha256 of the presented key (only exact-hash rows visible)
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT nullif(pg_catalog.current_setting('app.user_id', true), '')::uuid $$;
CREATE FUNCTION app_project_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT nullif(pg_catalog.current_setting('app.project_id', true), '')::uuid $$;
CREATE FUNCTION app_key_hash() RETURNS bytea LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT decode(nullif(pg_catalog.current_setting('app.key_hash', true), ''), 'hex') $$;
REVOKE ALL ON FUNCTION app_user_id(), app_project_id(), app_key_hash() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_id(), app_project_id(), app_key_hash() TO api, worker_core;

CREATE TABLE projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users (id),
  name       text NOT NULL,
  workflow   text NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_name_len CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT projects_workflow CHECK (workflow IN ('supabase', 'vercel', 'custom'))
);
-- Query: list/count a user's live projects (quota check, GET /v1/projects).
CREATE INDEX projects_owner_live ON projects (owner_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE environments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT environments_kind CHECK (kind IN ('test', 'live')),
  UNIQUE (project_id, kind),
  UNIQUE (id, project_id) -- target of composite FKs: child rows cannot mix project/environment
);

CREATE TABLE api_keys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  slot           smallint NOT NULL,
  label          text NOT NULL,
  prefix         text NOT NULL,
  key_hash       bytea NOT NULL UNIQUE, -- lookup: auth by presented key (unique index)
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  last_used_at   timestamptz,
  CONSTRAINT api_keys_slot CHECK (slot IN (1, 2)),
  CONSTRAINT api_keys_label_len CHECK (char_length(label) BETWEEN 1 AND 60),
  CONSTRAINT api_keys_prefix_len CHECK (char_length(prefix) BETWEEN 6 AND 24),
  CONSTRAINT api_keys_hash_len CHECK (octet_length(key_hash) = 32),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
-- DB-enforced: at most 2 active keys per environment (rotation = new then revoke old).
CREATE UNIQUE INDEX api_keys_active_slot ON api_keys (environment_id, slot) WHERE revoked_at IS NULL;
-- Query: list keys of one environment, newest first.
CREATE INDEX api_keys_env_created ON api_keys (environment_id, created_at DESC);

-- audit_log: expand (nullable) for project-scoped events.
ALTER TABLE audit_log ADD COLUMN project_id uuid, ADD COLUMN target_id uuid;

-- RLS (FORCE: also binds owner). Ownership = projects.owner_id = app.user_id.
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
CREATE POLICY projects_owner_or_ingest ON projects FOR SELECT TO api
  USING (owner_id = app_user_id() OR id = app_project_id());
CREATE POLICY projects_insert ON projects FOR INSERT TO api WITH CHECK (owner_id = app_user_id());
CREATE POLICY projects_update ON projects FOR UPDATE TO api
  USING (owner_id = app_user_id()) WITH CHECK (owner_id = app_user_id());
GRANT SELECT, INSERT ON projects TO api;
GRANT UPDATE (name, deleted_at) ON projects TO api;

ALTER TABLE environments ENABLE ROW LEVEL SECURITY;
ALTER TABLE environments FORCE ROW LEVEL SECURITY;
CREATE POLICY environments_select ON environments FOR SELECT TO api
  USING (project_id = app_project_id()
         OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY environments_insert ON environments FOR INSERT TO api
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT, INSERT ON environments TO api;

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY api_keys_select ON api_keys FOR SELECT TO api
  USING (key_hash = app_key_hash()
         OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY api_keys_insert ON api_keys FOR INSERT TO api
  WITH CHECK (created_by = app_user_id()
              AND project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY api_keys_update ON api_keys FOR UPDATE TO api
  USING (key_hash = app_key_hash()
         OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (key_hash = app_key_hash()
         OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT, INSERT ON api_keys TO api;
GRANT UPDATE (revoked_at, last_used_at) ON api_keys TO api;

-- Supabase Data API roles: nothing (see supabase_hardening). No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.projects, public.environments, public.api_keys FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE api_keys;
DROP TABLE environments;
DROP TABLE projects;
ALTER TABLE audit_log DROP COLUMN project_id, DROP COLUMN target_id;
DROP FUNCTION app_key_hash();
DROP FUNCTION app_project_id();
DROP FUNCTION app_user_id();
