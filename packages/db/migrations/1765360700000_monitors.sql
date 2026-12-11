-- Up Migration
-- P1.7: API health monitors + checks, new incident kind `monitor_down`. Expand-only: new tables, new grants for
-- worker_monitor, two CHECK constraints widened by one value (no data change).

GRANT EXECUTE ON FUNCTION app_project_id() TO worker_monitor;

-- ---- monitors ----------------------------------------------------------------------------------------------
CREATE TABLE monitors (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL,
  environment_id       uuid NOT NULL,
  name                 text NOT NULL,
  url                  text NOT NULL,                 -- GET only. Validated at create and on EVERY run (safeFetch).
  host                 text NOT NULL,                 -- normalized hostname: per-target concurrency cap across projects
  interval_s           integer NOT NULL,
  timeout_ms           integer NOT NULL,
  expected_status      jsonb NOT NULL,                -- [{"from":200,"to":299}, ...]
  latency_threshold_ms integer,
  assertions           jsonb NOT NULL DEFAULT '[]',   -- [{path, op, value?}] (≤10, own resolver, no regex/eval)
  fail_threshold       integer NOT NULL DEFAULT 2,    -- consecutive fails: unknown|up → down
  recover_threshold    integer NOT NULL DEFAULT 2,    -- consecutive passes: unknown|down → up
  enabled              boolean NOT NULL DEFAULT true,
  config_version       integer NOT NULL DEFAULT 1,    -- bumped on every config edit: a result for an older config is dropped
  -- state (written by worker_monitor, atomically, together with the check row)
  state                text NOT NULL DEFAULT 'unknown',
  fail_streak          integer NOT NULL DEFAULT 0,
  pass_streak          integer NOT NULL DEFAULT 0,
  state_seq            integer NOT NULL DEFAULT 0,    -- counts up/down transitions: link key of the incident
  state_changed_at     timestamptz,
  last_checked_at      timestamptz,
  last_class           text,
  last_status          integer,
  last_ms              integer,
  last_error_code      text,
  -- schedule + lease (fencing: a result is recorded only by the holder of lease_id)
  next_run_at          timestamptz NOT NULL DEFAULT now(),
  lease_id             uuid,
  leased_until         timestamptz,
  leased_by            text,
  claim_count          integer NOT NULL DEFAULT 0,    -- claims since the last recorded result (poison bound)
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  UNIQUE (id, environment_id),
  CONSTRAINT monitors_name CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT monitors_url CHECK (char_length(url) BETWEEN 8 AND 2048 AND url ~ '^https?://'),
  CONSTRAINT monitors_host CHECK (char_length(host) BETWEEN 1 AND 253),
  CONSTRAINT monitors_interval CHECK (interval_s BETWEEN 60 AND 86400),                -- hard floor; config may raise it
  CONSTRAINT monitors_timeout CHECK (timeout_ms BETWEEN 100 AND 30000),
  CONSTRAINT monitors_expected CHECK (jsonb_typeof(expected_status) = 'array' AND jsonb_array_length(expected_status) BETWEEN 1 AND 10),
  CONSTRAINT monitors_latency CHECK (latency_threshold_ms IS NULL OR latency_threshold_ms BETWEEN 1 AND 120000),
  CONSTRAINT monitors_assertions CHECK (jsonb_typeof(assertions) = 'array' AND jsonb_array_length(assertions) <= 10),
  CONSTRAINT monitors_thresholds CHECK (fail_threshold BETWEEN 1 AND 10 AND recover_threshold BETWEEN 1 AND 10),
  CONSTRAINT monitors_state CHECK (state IN ('unknown', 'up', 'down')),
  CONSTRAINT monitors_streaks CHECK (fail_streak >= 0 AND pass_streak >= 0 AND state_seq >= 0 AND claim_count >= 0),
  CONSTRAINT monitors_last_class CHECK (last_class IS NULL OR last_class IN ('pass', 'fail', 'blocked_target', 'internal_error')),
  CONSTRAINT monitors_lease CHECK ((lease_id IS NULL) = (leased_until IS NULL))
);
-- Query: claimDueMonitors (WHERE enabled AND next_run_at <= now AND lease free ORDER BY next_run_at, id FOR UPDATE SKIP LOCKED).
CREATE INDEX monitors_due ON monitors (next_run_at, id) WHERE enabled;
-- Query: reapExpiredLeases (WHERE lease_id IS NOT NULL AND leased_until < now).
CREATE INDEX monitors_leased ON monitors (leased_until) WHERE lease_id IS NOT NULL;
-- Query: dashboard list per environment + quota count (project_id).
CREATE INDEX monitors_env ON monitors (environment_id, created_at, id);
CREATE INDEX monitors_project ON monitors (project_id);

-- ---- checks (one row per recorded run; never the body) ----------------------------------------------------
CREATE TABLE monitor_checks (
  id             uuid PRIMARY KEY,
  monitor_id     uuid NOT NULL,
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  checked_at     timestamptz NOT NULL,             -- server time (I13)
  class          text NOT NULL,
  status         integer,
  ms             integer,
  error_code     text,
  bytes          integer,
  assertions     jsonb NOT NULL DEFAULT '[]',       -- [{i, ok, actual?}] small, scrubbed, UNTRUSTED display data
  transition     text,                              -- 'up' | 'down' when this check flipped the state
  FOREIGN KEY (monitor_id, environment_id) REFERENCES monitors (id, environment_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT monitor_checks_class CHECK (class IN ('pass', 'fail', 'blocked_target', 'internal_error')),
  CONSTRAINT monitor_checks_transition CHECK (transition IS NULL OR transition IN ('up', 'down')),
  CONSTRAINT monitor_checks_assertions CHECK (jsonb_typeof(assertions) = 'array' AND jsonb_array_length(assertions) <= 10),
  CONSTRAINT monitor_checks_nums CHECK ((status IS NULL OR status BETWEEN 0 AND 999) AND (ms IS NULL OR ms >= 0) AND (bytes IS NULL OR bytes >= 0))
);
-- Query: history of one monitor, newest first (P1.9) + latest-N for the dashboard.
CREATE INDEX monitor_checks_history ON monitor_checks (monitor_id, checked_at DESC, id);
-- Query: retention purge (P1.10): WHERE checked_at < cutoff.
CREATE INDEX monitor_checks_age ON monitor_checks (checked_at);

-- ---- new incident kind (widen two CHECKs by one value) ----------------------------------------------------
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down'));

-- ---- RLS ----------------------------------------------------------------------------------------------------
ALTER TABLE monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE monitors FORCE ROW LEVEL SECURITY;
ALTER TABLE monitor_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE monitor_checks FORCE ROW LEVEL SECURITY;

-- Owners (dashboard ctx): full CRUD of own monitors, read of own checks.
CREATE POLICY monitors_owner ON monitors FOR ALL TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY monitor_checks_owner_select ON monitor_checks FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT, DELETE ON monitors TO api;
GRANT INSERT (project_id, environment_id, name, url, host, interval_s, timeout_ms, expected_status, latency_threshold_ms, assertions,
  fail_threshold, recover_threshold, enabled, next_run_at) ON monitors TO api;
GRANT UPDATE (name, url, host, interval_s, timeout_ms, expected_status, latency_threshold_ms, assertions, fail_threshold, recover_threshold,
  enabled, config_version, state, fail_streak, pass_streak, next_run_at, lease_id, leased_until, leased_by, updated_at) ON monitors TO api;
GRANT SELECT ON monitor_checks TO api;
-- Deleting a monitor resolves its live incident silently (no "recovered" mail: nothing recovered): api already has
-- column-limited UPDATE on incidents. Only its OWN incident rows are reachable (incidents_owner_update policy).

-- worker_monitor = the ONLY role that touches customer URLs (egress-filtered, separate process). It can: claim/lease due
-- monitors (cross-project), record results + checks in a project ctx, enqueue `monitor` jobs. No incidents, no alerts,
-- no recipients, no events, no reads of jobs.
CREATE POLICY monitors_monitor_select ON monitors FOR SELECT TO worker_monitor USING (true);
CREATE POLICY monitors_monitor_update ON monitors FOR UPDATE TO worker_monitor USING (true) WITH CHECK (true);
GRANT SELECT ON monitors TO worker_monitor;
GRANT UPDATE (next_run_at, lease_id, leased_until, leased_by, claim_count, state, fail_streak, pass_streak, state_seq, state_changed_at,
  last_checked_at, last_class, last_status, last_ms, last_error_code) ON monitors TO worker_monitor;
CREATE POLICY monitor_checks_monitor_insert ON monitor_checks FOR INSERT TO worker_monitor WITH CHECK (project_id = app_project_id());
GRANT INSERT ON monitor_checks TO worker_monitor;
CREATE POLICY jobs_monitor_insert ON jobs FOR INSERT TO worker_monitor WITH CHECK (project_id = app_project_id() AND queue = 'monitor');
GRANT INSERT (project_id, queue, payload, dedupe_key, run_after, created_at) ON jobs TO worker_monitor;

-- worker_core: handles `monitor` jobs in the job's project ctx (reads the monitor to open/resolve its incident).
CREATE POLICY monitors_core_select ON monitors FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT ON monitors TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.monitors, public.monitor_checks FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind = 'monitor_down';
DELETE FROM incidents WHERE kind = 'monitor_down';
DELETE FROM alert_rules WHERE kind = 'monitor_down';
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow'));
DROP POLICY jobs_monitor_insert ON jobs;
REVOKE ALL ON jobs FROM worker_monitor;
DROP TABLE monitor_checks;
DROP TABLE monitors;
REVOKE EXECUTE ON FUNCTION app_project_id() FROM worker_monitor;
