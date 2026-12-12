-- Up Migration
-- P2.7 (ADR 004): incident kind `email_status_not_applied` (Resend reported an email event; the app step did not run).
-- Expand-only: two CHECKs widened by one value. No table, column, grant or data change.
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied'));

-- Down Migration
DELETE FROM incident_links WHERE kind = 'email_status_not_applied';
DELETE FROM incidents WHERE kind = 'email_status_not_applied';
DELETE FROM alert_rules WHERE kind = 'email_status_not_applied';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing'));
