-- Up Migration
-- P1.10: retention, deleted-project purge, account deletion, worker heartbeats. Expand-only: new columns (nullable or
-- defaulted), indexes, grants. Indexes are built in the migration tx (no live data yet); on a large table, build them
-- CONCURRENTLY out of band first.
--
-- Delete rights live in a separate NOLOGIN role. worker_core is a member but does NOT inherit it (NOINHERIT): only a
-- maintenance transaction does SET LOCAL ROLE worker_retention. Job handler transactions cannot delete anything, and
-- no new login or password is needed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worker_retention') THEN
    CREATE ROLE worker_retention NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END $$;
GRANT worker_retention TO worker_core;
GRANT USAGE ON SCHEMA public TO worker_retention;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'events', 'sdk_health', 'daily_usage', 'incidents', 'incident_links', 'monitor_checks',
                           'jobs', 'email_outbox', 'alert_cooldowns', 'inbound_webhook_events'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO worker_retention USING (true)', t || '_retention_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO worker_retention USING (true)', t || '_retention_delete', t);
    EXECUTE format('GRANT SELECT, DELETE ON %I TO worker_retention', t);
  END LOOP;
END $$;
-- Purge needs the ids that link a project to its rows, nothing else of these tables.
CREATE POLICY environments_retention_select ON environments FOR SELECT TO worker_retention USING (true);
GRANT SELECT (id, project_id) ON environments TO worker_retention;
CREATE POLICY monitors_retention_select ON monitors FOR SELECT TO worker_retention USING (true);
GRANT SELECT (id, environment_id) ON monitors TO worker_retention;

-- Deleted projects: only rows already soft-deleted by their owner are visible to (and removable by) these.
CREATE POLICY projects_retention_select ON projects FOR SELECT TO worker_retention USING (deleted_at IS NOT NULL);
CREATE POLICY projects_retention_delete ON projects FOR DELETE TO worker_retention USING (deleted_at IS NOT NULL);
GRANT SELECT (id, deleted_at), DELETE ON projects TO worker_retention;

-- Account deletion: the row stays as an id-only tombstone, so a still-valid token cannot re-create the account.
ALTER TABLE users
  ADD COLUMN deleted_at           timestamptz,
  ADD COLUMN auth_deleted_at      timestamptz,
  ADD COLUMN auth_delete_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN auth_delete_after    timestamptz;
GRANT UPDATE (deleted_at) ON users TO api;
CREATE POLICY users_worker_select ON users FOR SELECT TO worker_core USING (deleted_at IS NOT NULL);
CREATE POLICY users_worker_update ON users FOR UPDATE TO worker_core USING (deleted_at IS NOT NULL) WITH CHECK (deleted_at IS NOT NULL);
GRANT SELECT (id, deleted_at, auth_deleted_at, auth_delete_attempts, auth_delete_after) ON users TO worker_core;
GRANT UPDATE (auth_deleted_at, auth_delete_attempts, auth_delete_after) ON users TO worker_core;
-- Query: accounts whose sign-in record still has to be removed.
CREATE INDEX users_auth_delete_due ON users (auth_delete_after, id) WHERE deleted_at IS NOT NULL AND auth_deleted_at IS NULL;
-- Query: soft-deleted projects waiting for purge.
CREATE INDEX projects_deleted ON projects (deleted_at, id) WHERE deleted_at IS NOT NULL;

-- Query: retention scans (WHERE <time> < cutoff ORDER BY <time> LIMIT n). monitor_checks and dead jobs already indexed.
CREATE INDEX deliveries_age ON deliveries (first_received_at);
CREATE INDEX events_age ON events (created_at);
CREATE INDEX sdk_health_age ON sdk_health (updated_at);
CREATE INDEX daily_usage_age ON daily_usage (day);
CREATE INDEX incidents_resolved_age ON incidents (resolved_at) WHERE status = 'resolved';
CREATE INDEX incident_links_age ON incident_links (created_at);
CREATE INDEX jobs_done_age ON jobs (completed_at) WHERE status = 'done';
CREATE INDEX email_outbox_age ON email_outbox (updated_at) WHERE status <> 'pending';
CREATE INDEX alert_cooldowns_age ON alert_cooldowns (last_alert_at);
CREATE INDEX inbound_webhook_events_age ON inbound_webhook_events (received_at);
-- Query: FK cascade from projects (purge) without scanning the whole queue.
CREATE INDEX jobs_project ON jobs (project_id);
-- Query: stale-outbox sweep (pending mails older than the threshold).
CREATE INDEX email_outbox_pending_age ON email_outbox (updated_at) WHERE status = 'pending';

-- Self-health: one row per worker kind (any live instance keeps it fresh). stats = counts only, no tenant data.
CREATE TABLE worker_heartbeats (
  kind    text PRIMARY KEY,
  beat_at timestamptz NOT NULL,
  stats   jsonb NOT NULL,
  CONSTRAINT worker_heartbeats_kind CHECK (kind IN ('core', 'monitor')),
  CONSTRAINT worker_heartbeats_stats CHECK (jsonb_typeof(stats) = 'object' AND octet_length(stats::text) <= 4096)
);
ALTER TABLE worker_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_heartbeats FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_heartbeats_read ON worker_heartbeats FOR SELECT TO api USING (true);
CREATE POLICY worker_heartbeats_core ON worker_heartbeats FOR ALL TO worker_core USING (kind = 'core') WITH CHECK (kind = 'core');
CREATE POLICY worker_heartbeats_monitor ON worker_heartbeats FOR ALL TO worker_monitor USING (kind = 'monitor') WITH CHECK (kind = 'monitor');
GRANT SELECT ON worker_heartbeats TO api;
GRANT SELECT, INSERT, UPDATE ON worker_heartbeats TO worker_core, worker_monitor;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.worker_heartbeats FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE worker_heartbeats;
DROP INDEX email_outbox_pending_age;
DROP INDEX jobs_project;
DROP INDEX inbound_webhook_events_age;
DROP INDEX alert_cooldowns_age;
DROP INDEX email_outbox_age;
DROP INDEX jobs_done_age;
DROP INDEX incident_links_age;
DROP INDEX incidents_resolved_age;
DROP INDEX daily_usage_age;
DROP INDEX sdk_health_age;
DROP INDEX events_age;
DROP INDEX deliveries_age;
DROP INDEX projects_deleted;
DROP INDEX users_auth_delete_due;
REVOKE SELECT (id, deleted_at, auth_deleted_at, auth_delete_attempts, auth_delete_after) ON users FROM worker_core;
REVOKE UPDATE (auth_deleted_at, auth_delete_attempts, auth_delete_after) ON users FROM worker_core;
DROP POLICY users_worker_update ON users;
DROP POLICY users_worker_select ON users;
REVOKE UPDATE (deleted_at) ON users FROM api;
ALTER TABLE users DROP COLUMN deleted_at, DROP COLUMN auth_deleted_at, DROP COLUMN auth_delete_attempts, DROP COLUMN auth_delete_after;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'events', 'sdk_health', 'daily_usage', 'incidents', 'incident_links', 'monitor_checks',
                           'jobs', 'email_outbox', 'alert_cooldowns', 'inbound_webhook_events'] LOOP
    EXECUTE format('DROP POLICY %I ON %I', t || '_retention_select', t);
    EXECUTE format('DROP POLICY %I ON %I', t || '_retention_delete', t);
    EXECUTE format('REVOKE ALL ON %I FROM worker_retention', t);
  END LOOP;
END $$;
DROP POLICY projects_retention_delete ON projects;
DROP POLICY projects_retention_select ON projects;
REVOKE ALL ON projects FROM worker_retention;
REVOKE SELECT (id, deleted_at) ON projects FROM worker_retention;
DROP POLICY monitors_retention_select ON monitors;
REVOKE SELECT (id, environment_id) ON monitors FROM worker_retention;
DROP POLICY environments_retention_select ON environments;
REVOKE SELECT (id, project_id) ON environments FROM worker_retention;
REVOKE USAGE ON SCHEMA public FROM worker_retention;
REVOKE worker_retention FROM worker_core;
-- Role kept on purpose, like the other roles: cluster-global.
