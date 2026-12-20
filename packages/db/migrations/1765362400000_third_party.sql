-- Up Migration
-- P4.4: the latest verdict per outside call an app declared expectations for. Expand-only: one table, two CHECKs widened.
-- Status, content type and key NAMES only: never a URL path, header, body or value.

CREATE TABLE third_party_checks (
  project_id       uuid NOT NULL,
  environment_id   uuid NOT NULL,
  label            text NOT NULL,
  host             text NOT NULL,
  result           text NOT NULL,
  status           smallint,
  content_class    text,
  reasons          text NOT NULL,
  missing          text NOT NULL,
  extra            text NOT NULL,
  check_id         uuid NOT NULL,
  mismatches       integer NOT NULL,
  mismatched_since timestamptz,
  checked_at       timestamptz NOT NULL,
  PRIMARY KEY (environment_id, label, host),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT third_party_checks_result CHECK (result IN ('match', 'mismatch')),
  CONSTRAINT third_party_checks_size CHECK (char_length(label) <= 64 AND char_length(host) <= 253 AND char_length(missing) <= 1100 AND char_length(extra) <= 1100)
);
CREATE INDEX third_party_checks_age ON third_party_checks (checked_at);

ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent', 'third_party_unexpected'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent', 'third_party_unexpected'));

ALTER TABLE third_party_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE third_party_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY third_party_checks_ingest_select ON third_party_checks FOR SELECT TO api USING (project_id = app_project_id());
CREATE POLICY third_party_checks_ingest_insert ON third_party_checks FOR INSERT TO api WITH CHECK (project_id = app_project_id());
CREATE POLICY third_party_checks_ingest_update ON third_party_checks FOR UPDATE TO api USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY third_party_checks_worker_select ON third_party_checks FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY third_party_checks_retention_select ON third_party_checks FOR SELECT TO worker_retention USING (true);
CREATE POLICY third_party_checks_retention_delete ON third_party_checks FOR DELETE TO worker_retention USING (true);
GRANT SELECT, INSERT, UPDATE ON third_party_checks TO api;
GRANT SELECT ON third_party_checks TO worker_core;
GRANT SELECT, DELETE ON third_party_checks TO worker_retention;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.third_party_checks FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind = 'third_party_unexpected';
DELETE FROM incidents WHERE kind = 'third_party_unexpected';
DELETE FROM alert_rules WHERE kind = 'third_party_unexpected';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent'));
DROP TABLE third_party_checks;
