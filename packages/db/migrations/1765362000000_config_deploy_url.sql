-- Up Migration
-- P3.4: setting names per deployment kind, and the host names of addresses a function reported. Expand-only: two new tables and
-- two CHECKs widened by two values. No value, path, query or credential is ever stored (I3): a name, a label, a host, a scheme.
--
-- Reports without a deployment kind (SDK 0.1.0 and hosts that do not say) stay in config_reports, unchanged. A report that says
-- where it came from goes into config_deploy_reports, one row per (environment, deployment kind, name), so a preview copy and
-- production cannot overwrite each other. Bounded per environment (ingest enforces the caps under a lock).

CREATE TABLE config_deploy_reports (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  deploy_env     text NOT NULL,
  name           text NOT NULL,
  present        boolean NOT NULL,
  reported_at    timestamptz NOT NULL,
  missing_since  timestamptz,
  sdk_instance   uuid NOT NULL,
  PRIMARY KEY (environment_id, deploy_env, name),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT config_deploy_reports_deploy CHECK (deploy_env IN ('production', 'preview', 'development', 'unknown')),
  CONSTRAINT config_deploy_reports_name CHECK (name ~ '^[A-Za-z_][A-Za-z0-9_]{0,99}$'),
  CONSTRAINT config_deploy_reports_since CHECK ((present AND missing_since IS NULL) OR (NOT present AND missing_since IS NOT NULL))
);

CREATE TABLE config_url_reports (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  deploy_env     text NOT NULL,
  label          text NOT NULL,
  host           text NOT NULL,
  scheme         text NOT NULL,
  reported_at    timestamptz NOT NULL,
  -- when host or scheme last changed: a new wrong address is a new occurrence, a repeated report is not
  changed_at     timestamptz NOT NULL,
  sdk_instance   uuid NOT NULL,
  PRIMARY KEY (environment_id, deploy_env, label),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT config_url_reports_deploy CHECK (deploy_env IN ('production', 'preview', 'development', 'unknown')),
  CONSTRAINT config_url_reports_label CHECK (label ~ '^[A-Za-z0-9_]{1,64}$'),
  CONSTRAINT config_url_reports_host CHECK (host ~ '^[a-z0-9.:-]{1,253}$'),
  CONSTRAINT config_url_reports_scheme CHECK (scheme IN ('http', 'https', 'other'))
);

ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret'));

ALTER TABLE config_deploy_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_deploy_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE config_url_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_url_reports FORCE ROW LEVEL SECURITY;

-- Same three readers as config_reports: ingest (own project: read, add, update), worker (read), the dashboard owner (read).
CREATE POLICY config_deploy_reports_ingest_select ON config_deploy_reports FOR SELECT TO api USING (project_id = app_project_id());
CREATE POLICY config_deploy_reports_ingest_insert ON config_deploy_reports FOR INSERT TO api WITH CHECK (project_id = app_project_id());
CREATE POLICY config_deploy_reports_ingest_update ON config_deploy_reports FOR UPDATE TO api USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY config_deploy_reports_owner_select ON config_deploy_reports FOR SELECT TO api USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY config_deploy_reports_worker_select ON config_deploy_reports FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT, INSERT ON config_deploy_reports TO api;
GRANT UPDATE (present, reported_at, missing_since, sdk_instance) ON config_deploy_reports TO api;
GRANT SELECT ON config_deploy_reports TO worker_core;

CREATE POLICY config_url_reports_ingest_select ON config_url_reports FOR SELECT TO api USING (project_id = app_project_id());
CREATE POLICY config_url_reports_ingest_insert ON config_url_reports FOR INSERT TO api WITH CHECK (project_id = app_project_id());
CREATE POLICY config_url_reports_ingest_update ON config_url_reports FOR UPDATE TO api USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY config_url_reports_owner_select ON config_url_reports FOR SELECT TO api USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY config_url_reports_worker_select ON config_url_reports FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT, INSERT ON config_url_reports TO api;
GRANT UPDATE (host, scheme, reported_at, changed_at, sdk_instance) ON config_url_reports TO api;
GRANT SELECT ON config_url_reports TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.config_deploy_reports, public.config_url_reports FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind IN ('config_url_suspect', 'env_public_secret');
DELETE FROM incidents WHERE kind IN ('config_url_suspect', 'env_public_secret');
DELETE FROM alert_rules WHERE kind IN ('config_url_suspect', 'env_public_secret');
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied'));
DROP TABLE config_url_reports;
DROP TABLE config_deploy_reports;
