-- Up Migration
-- P3.1/P4.2/P4.3 (ADR 006): route counts in 5-minute buckets. Expand-only: five new tables, two CHECKs widened.
-- Nothing here holds a path, query, header, body or value: a route TEMPLATE, counts, times, and response key names.

CREATE TABLE route_stats (
  project_id      uuid NOT NULL,
  environment_id  uuid NOT NULL,
  deploy_env      text NOT NULL,
  route           text NOT NULL,
  method          text NOT NULL,
  bucket          timestamptz NOT NULL,
  total           integer NOT NULL DEFAULT 0,
  ok              integer NOT NULL DEFAULT 0,
  client_err      integer NOT NULL DEFAULT 0,
  server_err      integer NOT NULL DEFAULT 0,
  auth_fail       integer NOT NULL DEFAULT 0,
  slow            integer NOT NULL DEFAULT 0,
  incomplete      integer NOT NULL DEFAULT 0,
  hist            integer[] NOT NULL DEFAULT '{0,0,0,0,0,0,0,0,0}',
  last_error_code text,
  last_release    text,
  PRIMARY KEY (environment_id, deploy_env, route, method, bucket),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT route_stats_route CHECK (char_length(route) BETWEEN 1 AND 100),
  CONSTRAINT route_stats_hist CHECK (cardinality(hist) = 9)
);
-- Query: the judged window and the last day of one environment.
CREATE INDEX route_stats_window ON route_stats (environment_id, bucket);
CREATE INDEX route_stats_age ON route_stats (bucket);

-- One row per request id, only to make replays harmless and to notice requests that never finished.
CREATE TABLE request_seen (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  request_id     uuid NOT NULL,
  deploy_env     text NOT NULL,
  route          text NOT NULL,
  method         text NOT NULL,
  received_at    timestamptz NOT NULL,
  max_ms         integer,
  done           boolean NOT NULL,
  swept          boolean NOT NULL DEFAULT false,
  PRIMARY KEY (environment_id, request_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
-- Query: the never-finished sweep (open requests older than their deadline).
CREATE INDEX request_seen_open ON request_seen (received_at) WHERE NOT done;
CREATE INDEX request_seen_age ON request_seen (received_at);

CREATE TABLE route_names (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  route          text NOT NULL,
  last_seen_at   timestamptz NOT NULL,
  PRIMARY KEY (environment_id, route),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
CREATE INDEX route_names_age ON route_names (last_seen_at);

CREATE TABLE route_shapes (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  deploy_env     text NOT NULL,
  route          text NOT NULL,
  method         text NOT NULL,
  status_class   smallint NOT NULL,
  family         text NOT NULL,
  keys           text NOT NULL,
  total          integer NOT NULL DEFAULT 0,
  first_seen_at  timestamptz NOT NULL,
  last_seen_at   timestamptz NOT NULL,
  PRIMARY KEY (environment_id, deploy_env, route, method, status_class, family),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT route_shapes_family CHECK (family IN ('error_key', 'message_key', 'json_other', 'html', 'empty', 'non_json')),
  CONSTRAINT route_shapes_keys CHECK (char_length(keys) <= 1024)
);
CREATE INDEX route_shapes_age ON route_shapes (last_seen_at);

CREATE TABLE request_usage (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  day            date NOT NULL,
  requests       integer NOT NULL,
  PRIMARY KEY (environment_id, day),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
CREATE INDEX request_usage_age ON request_usage (day);

ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent'));
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent',
  'route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent'));

-- ---- RLS and grants -------------------------------------------------------------------------------------------
-- Ingest (api, project ctx) reads and adds; the dashboard owner reads; the worker reads and records never-finished requests.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['route_stats', 'request_seen', 'route_names', 'route_shapes', 'request_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO api USING (project_id = app_project_id())', t || '_ingest_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO api WITH CHECK (project_id = app_project_id())', t || '_ingest_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO api USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id())', t || '_ingest_update', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO api', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO worker_retention USING (true)', t || '_retention_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO worker_retention USING (true)', t || '_retention_delete', t);
    EXECUTE format('GRANT SELECT, DELETE ON %I TO worker_retention', t);
  END LOOP;
END $$;
CREATE POLICY route_stats_owner_select ON route_stats FOR SELECT TO api USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));

-- The health check counts these for the project owner too.
CREATE POLICY route_shapes_owner_select ON route_shapes FOR SELECT TO api USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));

CREATE POLICY route_stats_worker_select ON route_stats FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY route_stats_worker_insert ON route_stats FOR INSERT TO worker_core WITH CHECK (project_id = app_project_id());
CREATE POLICY route_stats_worker_update ON route_stats FOR UPDATE TO worker_core USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT ON route_stats TO worker_core;
GRANT UPDATE (incomplete) ON route_stats TO worker_core;
-- The sweep finds overdue requests across projects (ids and route names only), then writes in one project's context.
CREATE POLICY request_seen_worker_select ON request_seen FOR SELECT TO worker_core USING (true);
CREATE POLICY request_seen_worker_update ON request_seen FOR UPDATE TO worker_core USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT ON request_seen TO worker_core;
GRANT UPDATE (done, swept) ON request_seen TO worker_core;
CREATE POLICY route_shapes_worker_select ON route_shapes FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT ON route_shapes TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.route_stats, public.request_seen, public.route_names, public.route_shapes, public.request_usage FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM incident_links WHERE kind IN ('route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent');
DELETE FROM incidents WHERE kind IN ('route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent');
DELETE FROM alert_rules WHERE kind IN ('route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent');
ALTER TABLE alert_rules DROP CONSTRAINT alert_rules_kind;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent'));
ALTER TABLE incidents DROP CONSTRAINT incidents_kind;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
  'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow', 'monitor_down', 'payment_not_applied', 'env_var_missing', 'email_status_not_applied',
  'config_url_suspect', 'env_public_secret', 'cors_misconfig', 'oauth_config_inconsistent'));
DROP TABLE request_usage, route_shapes, route_names, request_seen, route_stats;
