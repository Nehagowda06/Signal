-- Up Migration
-- P3.6: monitor kind 'cors_check' and incident kind 'cors_misconfig'. Expand-only: one nullable column, CHECKs widened by one value.
-- `cors` = {origins[], method, headers[], credentials}: the user's own declared origins and header NAMES, never a header value.
ALTER TABLE monitors ADD COLUMN cors jsonb;
ALTER TABLE monitors DROP CONSTRAINT monitors_kind;
ALTER TABLE monitors ADD CONSTRAINT monitors_kind CHECK (kind IN ('http', 'endpoint_probe', 'cors_check'));
ALTER TABLE monitors ADD CONSTRAINT monitors_cors CHECK ((kind = 'cors_check') = (cors IS NOT NULL) AND (cors IS NULL OR jsonb_typeof(cors) = 'object'));
GRANT INSERT (cors), UPDATE (cors) ON monitors TO api;

-- The CORS incident names the origin that failed, which is in the latest check row: worker_core may read its job's project only.
CREATE POLICY monitor_checks_core_select ON monitor_checks FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT ON monitor_checks TO worker_core;

ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig'));

-- Down Migration
DROP POLICY monitor_checks_core_select ON monitor_checks;
REVOKE SELECT ON monitor_checks FROM worker_core;
DELETE FROM incident_links WHERE kind = 'cors_misconfig';
DELETE FROM incidents WHERE kind = 'cors_misconfig';
DELETE FROM alert_rules WHERE kind = 'cors_misconfig';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret'));
DELETE FROM monitors WHERE kind = 'cors_check';
ALTER TABLE monitors DROP CONSTRAINT monitors_cors;
ALTER TABLE monitors DROP CONSTRAINT monitors_kind;
ALTER TABLE monitors ADD CONSTRAINT monitors_kind CHECK (kind IN ('http', 'endpoint_probe'));
ALTER TABLE monitors DROP COLUMN cors;
