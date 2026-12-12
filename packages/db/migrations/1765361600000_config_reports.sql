-- Up Migration
-- P2.5 (ADR 004): environment-variable NAMES a customer function reported at start, and the incident kind `env_var_missing`.
-- Expand-only: one new table, two CHECKs widened by one value (no data change). No value is ever stored (I3): a row says
-- "this name was set / not set when the function last reported", nothing else.
--
-- One row per (environment, name): the LATEST report wins by server receive time (I13), so a name that was missing and is
-- set later flips to present. `missing_since` is the server time of the report that started the current missing stretch
-- (NULL while present); it keys the incident link, so repeated reports of the same stretch are one occurrence and a later
-- stretch opens a new incident. Bounded: at most 200 names per environment (ingest enforces it under a lock).

CREATE TABLE config_reports (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  name           text NOT NULL,
  present        boolean NOT NULL,
  reported_at    timestamptz NOT NULL,
  missing_since  timestamptz,
  sdk_instance   uuid NOT NULL,
  PRIMARY KEY (environment_id, name),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT config_reports_name CHECK (name ~ '^[A-Za-z_][A-Za-z0-9_]{0,99}$'),
  CONSTRAINT config_reports_since CHECK ((present AND missing_since IS NULL) OR (NOT present AND missing_since IS NOT NULL))
);

-- ---- new incident kind (widen two CHECKs by one value) ----------------------------------------------------
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing'));

-- ---- RLS ----------------------------------------------------------------------------------------------------
ALTER TABLE config_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_reports FORCE ROW LEVEL SECURITY;

-- Ingest ctx (API key → one project): reads, adds and updates its own project's rows. No delete: rows age out with the environment.
CREATE POLICY config_reports_ingest_select ON config_reports FOR SELECT TO api USING (project_id = app_project_id());
CREATE POLICY config_reports_ingest_insert ON config_reports FOR INSERT TO api WITH CHECK (project_id = app_project_id());
CREATE POLICY config_reports_ingest_update ON config_reports FOR UPDATE TO api USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT ON config_reports TO api;
GRANT UPDATE (present, reported_at, missing_since, sdk_instance) ON config_reports TO api;

-- worker_core (config job, project ctx): reads only. It turns the rows into incidents.
CREATE POLICY config_reports_worker_select ON config_reports FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT ON config_reports TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.config_reports FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind = 'env_var_missing';
DELETE FROM incidents WHERE kind = 'env_var_missing';
DELETE FROM alert_rules WHERE kind = 'env_var_missing';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied'));
DROP TABLE config_reports;
