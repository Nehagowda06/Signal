-- Up Migration
-- P3.7: the sign-in redirect settings a user declares for one environment (no secret: an app address and the redirect
-- addresses registered at their provider). Expand-only: one new table, two CHECKs widened by one value.

CREATE TABLE oauth_configs (
  project_id     uuid NOT NULL,
  environment_id uuid PRIMARY KEY,
  app_origin     text NOT NULL,
  redirect_uris  text[] NOT NULL,
  callback_path  text,
  updated_at     timestamptz NOT NULL,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT oauth_configs_origin CHECK (char_length(app_origin) <= 300),
  CONSTRAINT oauth_configs_uris CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10 AND char_length(array_to_string(redirect_uris, ' ')) <= 5100),
  CONSTRAINT oauth_configs_path CHECK (callback_path IS NULL OR char_length(callback_path) <= 300)
);

ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent'));

ALTER TABLE oauth_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_configs FORCE ROW LEVEL SECURITY;

-- The dashboard owner manages their own; the worker only reads its job's project. Ingest (API keys) has no access.
CREATE POLICY oauth_configs_owner ON oauth_configs FOR ALL TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY oauth_configs_worker_select ON oauth_configs FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT, DELETE ON oauth_configs TO api;
GRANT INSERT (project_id, environment_id, app_origin, redirect_uris, callback_path, updated_at) ON oauth_configs TO api;
GRANT UPDATE (app_origin, redirect_uris, callback_path, updated_at) ON oauth_configs TO api;
GRANT SELECT ON oauth_configs TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.oauth_configs FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind = 'oauth_config_inconsistent';
DELETE FROM incidents WHERE kind = 'oauth_config_inconsistent';
DELETE FROM alert_rules WHERE kind = 'oauth_config_inconsistent';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig'));
DROP TABLE oauth_configs;
