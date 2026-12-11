-- Up Migration
-- P2.4 (ADR 004): expected-step rules per environment + new incident kind `payment_not_applied`. Expand-only: one new table,
-- two CHECKs widened by one value (no data change).
--
-- A rule says "a processed delivery of <provider> <event_type> must report these steps as ok" (`steps` = all of them,
-- `any_of` = at least one of them when non-empty). event_type is exact or a family `prefix.*`. Rows come from the user
-- (dashboard API) or from the worker, which adds an enabled row the first time a processed, verified delivery reports a
-- starter step name for that event type (source = 'auto'). No row = rule off: an unannotated handler never alarms.

CREATE TABLE expected_step_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider       text NOT NULL,
  event_type     text NOT NULL,
  steps          text[] NOT NULL DEFAULT '{}',
  any_of         text[] NOT NULL DEFAULT '{}',
  enabled        boolean NOT NULL DEFAULT true,
  source         text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  -- Lookup by (environment, provider, exact event type) and the dedupe of the worker's auto-insert. Also serves the
  -- dashboard list of one environment (bounded by the per-environment quota).
  UNIQUE (environment_id, provider, event_type),
  CONSTRAINT step_rules_provider CHECK (provider ~ '^(stripe|resend|github|custom:[a-z0-9][a-z0-9_-]{0,39})$'),
  CONSTRAINT step_rules_event_type CHECK (event_type ~ '^[A-Za-z0-9_:.-]{1,98}(\.\*)?$'),
  CONSTRAINT step_rules_source CHECK (source IN ('auto', 'user')),
  CONSTRAINT step_rules_steps CHECK (cardinality(steps) <= 10 AND cardinality(any_of) <= 10 AND cardinality(steps) + cardinality(any_of) >= 1),
  CONSTRAINT step_rules_names CHECK (array_to_string(steps, ',') ~ '^[a-z0-9_.:,-]*$' AND array_to_string(any_of, ',') ~ '^[a-z0-9_.:,-]*$'
    AND char_length(array_to_string(steps, ',')) <= 650 AND char_length(array_to_string(any_of, ',')) <= 650
    AND NOT ('' = ANY (steps)) AND NOT ('' = ANY (any_of)))
);

-- ---- new incident kind (widen two CHECKs by one value) ----------------------------------------------------
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied'));

-- ---- RLS ----------------------------------------------------------------------------------------------------
ALTER TABLE expected_step_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE expected_step_rules FORCE ROW LEVEL SECURITY;

-- Owners (dashboard ctx): full CRUD of the rules of their own projects. Environment, project, source and timestamps
-- are never taken from a request body (the repo sets them).
CREATE POLICY step_rules_owner ON expected_step_rules FOR ALL TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT, DELETE ON expected_step_rules TO api;
GRANT INSERT (project_id, environment_id, provider, event_type, steps, any_of, enabled, source) ON expected_step_rules TO api;
GRANT UPDATE (steps, any_of, enabled, source, updated_at) ON expected_step_rules TO api;

-- worker_core (detect job, project ctx): reads the rules and may ADD one (never change or delete one).
CREATE POLICY step_rules_worker_select ON expected_step_rules FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY step_rules_worker_insert ON expected_step_rules FOR INSERT TO worker_core WITH CHECK (project_id = app_project_id());
GRANT SELECT ON expected_step_rules TO worker_core;
GRANT INSERT (project_id, environment_id, provider, event_type, steps, any_of, enabled, source) ON expected_step_rules TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.expected_step_rules FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind = 'payment_not_applied';
DELETE FROM incidents WHERE kind = 'payment_not_applied';
DELETE FROM alert_rules WHERE kind = 'payment_not_applied';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down'));
DROP TABLE expected_step_rules;
