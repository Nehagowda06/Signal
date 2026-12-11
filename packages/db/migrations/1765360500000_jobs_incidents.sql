-- Up Migration
-- P1.5: job leasing columns, incidents + links, worker_core policies. Additive only (expand step).

-- ---- jobs: lease fencing + dead-letter -------------------------------------------------------------------
ALTER TABLE jobs
  ADD COLUMN lease_id     uuid,        -- fencing token: complete/fail/extend must present the lease they were given
  ADD COLUMN completed_at timestamptz,
  ADD CONSTRAINT jobs_queue_name CHECK (queue ~ '^[a-z][a-z_]{0,39}$'),
  ADD CONSTRAINT jobs_last_error_len CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  ADD CONSTRAINT jobs_attempts CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 100),
  ADD CONSTRAINT jobs_leased_has_lease CHECK (status <> 'leased' OR (leased_until IS NOT NULL AND lease_id IS NOT NULL)),
  ADD CONSTRAINT jobs_dead_has_ts CHECK (status <> 'dead' OR dead_at IS NOT NULL);
-- Query: reclaimExpired (WHERE queue=$1 AND status='leased' AND leased_until < now ORDER BY leased_until).
CREATE INDEX jobs_reclaim ON jobs (queue, leased_until) WHERE status = 'leased';
-- Query: listDeadJobs (WHERE status='dead' ORDER BY dead_at, id).
CREATE INDEX jobs_dead ON jobs (dead_at, id) WHERE status = 'dead';
-- Query: sweeper candidates (WHERE outcome IS NULL AND signature <> 'invalid' AND NOT synthetic AND provider=$ AND first_received_at BETWEEN ..).
CREATE INDEX deliveries_unfinished ON deliveries (provider, first_received_at) WHERE outcome IS NULL AND signature <> 'invalid' AND NOT synthetic;

-- ---- incidents -----------------------------------------------------------------------------------------
CREATE TABLE incidents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL,
  environment_id       uuid NOT NULL,
  kind                 text NOT NULL,
  subject_key          text NOT NULL,
  severity             text NOT NULL,
  basis                text NOT NULL,
  confidence           text NOT NULL,
  status               text NOT NULL DEFAULT 'open',
  occurrence_count     integer NOT NULL DEFAULT 0, -- = number of incident_links (counted only on first link insert)
  first_seen_at        timestamptz NOT NULL,       -- server receive time (I13)
  last_seen_at         timestamptz NOT NULL,
  last_evidence        jsonb,                      -- small, scrubbed, display only
  acknowledged_at      timestamptz,
  resolved_at          timestamptz,
  resolved_by          text,
  previous_incident_id uuid REFERENCES incidents (id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  UNIQUE (id, environment_id),
  CONSTRAINT incidents_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
    'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow')),
  CONSTRAINT incidents_severity CHECK (severity IN ('low', 'medium', 'high')),
  CONSTRAINT incidents_basis CHECK (basis IN ('evidence', 'hypothesis')),
  CONSTRAINT incidents_confidence CHECK (confidence IN ('low', 'medium', 'high')),
  CONSTRAINT incidents_status CHECK (status IN ('open', 'acknowledged', 'resolved')),
  CONSTRAINT incidents_resolved_by CHECK (resolved_by IS NULL OR resolved_by IN ('auto', 'user')),
  CONSTRAINT incidents_resolved_consistent CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
  CONSTRAINT incidents_subject_len CHECK (char_length(subject_key) BETWEEN 1 AND 200),
  CONSTRAINT incidents_count CHECK (occurrence_count >= 0)
);
-- I4: at most ONE live incident per (environment, kind, subject) — concurrent detectors converge on it.
CREATE UNIQUE INDEX incidents_live_subject ON incidents (environment_id, kind, subject_key) WHERE status IN ('open', 'acknowledged');
-- Query: dashboard list per environment, newest activity first (P1.9) + previous_incident lookup (kind/subject, resolved).
CREATE INDEX incidents_env_recent ON incidents (environment_id, last_seen_at DESC, id);
CREATE INDEX incidents_resolved_subject ON incidents (environment_id, kind, subject_key, resolved_at DESC) WHERE status = 'resolved';
CREATE INDEX incidents_prev ON incidents (previous_incident_id) WHERE previous_incident_id IS NOT NULL;

-- Evidence units. UNIQUE (environment, kind, link_key): a delivery/event is linked at most once per kind,
-- ever → replaying an old job can neither recount nor reopen (counters move only on first insert, I4).
CREATE TABLE incident_links (
  incident_id    uuid NOT NULL,
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  kind           text NOT NULL,
  link_key       text NOT NULL,
  provider       text NOT NULL,
  event_id       text,        -- TRUSTED event identity only (signature valid)
  delivery_id    uuid,        -- SDK delivery id; no FK: retention may purge deliveries, incidents outlive them
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (incident_id, link_key),
  FOREIGN KEY (incident_id, environment_id) REFERENCES incidents (id, environment_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  UNIQUE (environment_id, kind, link_key),
  CONSTRAINT incident_links_key_len CHECK (char_length(link_key) BETWEEN 1 AND 300)
);
-- Query: auto-resolve (links of live incidents by trusted event / by delivery).
CREATE INDEX incident_links_event ON incident_links (environment_id, provider, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX incident_links_delivery ON incident_links (environment_id, delivery_id) WHERE delivery_id IS NOT NULL;

-- ---- RLS -------------------------------------------------------------------------------------------------
ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE incidents FORCE ROW LEVEL SECURITY;
ALTER TABLE incident_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_links FORCE ROW LEVEL SECURITY;

-- Owners (dashboard ctx): read; acknowledge/resolve via column-limited UPDATE.
CREATE POLICY incidents_owner_select ON incidents FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY incidents_owner_update ON incidents FOR UPDATE TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY incident_links_owner_select ON incident_links FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
GRANT SELECT ON incidents, incident_links TO api;
GRANT UPDATE (status, acknowledged_at, resolved_at, resolved_by) ON incidents TO api;
-- Manual resolve enqueues the recovery alert job in the same tx: api needs owner-scoped enqueue.
CREATE POLICY jobs_owner_insert ON jobs FOR INSERT TO api
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY jobs_owner_select ON jobs FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));

-- worker_core: handlers run in a project ctx (app.project_id = the job's project). Writes + reads of tenant
-- data are bound to it; only the queue itself and the sweeper's delivery scan are cross-project.
CREATE POLICY incidents_worker ON incidents FOR ALL TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY incident_links_worker ON incident_links FOR ALL TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
CREATE POLICY delivery_calls_worker_select ON delivery_calls FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY events_worker_select ON events FOR SELECT TO worker_core USING (project_id = app_project_id());
CREATE POLICY sdk_health_worker_select ON sdk_health FOR SELECT TO worker_core USING (project_id = app_project_id());
-- Sweeper scan: finds unfinished deliveries across projects (read only); findings are written in project ctx.
CREATE POLICY deliveries_worker_select ON deliveries FOR SELECT TO worker_core USING (true);
-- ...and its NOT EXISTS (already linked?) probe must see links of every project.
CREATE POLICY incident_links_worker_scan ON incident_links FOR SELECT TO worker_core USING (true);
-- Queue: claim/complete/fail span projects; enqueue (alert jobs) only for the ctx project.
CREATE POLICY jobs_worker_select ON jobs FOR SELECT TO worker_core USING (true);
CREATE POLICY jobs_worker_update ON jobs FOR UPDATE TO worker_core USING (true) WITH CHECK (true);
CREATE POLICY jobs_worker_insert ON jobs FOR INSERT TO worker_core WITH CHECK (project_id = app_project_id());

GRANT SELECT ON deliveries, delivery_calls, events, sdk_health TO worker_core;
GRANT SELECT, INSERT, UPDATE ON incidents TO worker_core;
GRANT SELECT, INSERT ON incident_links TO worker_core;
GRANT SELECT, INSERT ON jobs TO worker_core;
GRANT UPDATE (status, attempts, run_after, leased_until, leased_by, lease_id, last_error, dead_at, completed_at) ON jobs TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.incidents, public.incident_links FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE incident_links;
DROP TABLE incidents;
DROP INDEX deliveries_unfinished;
DROP POLICY jobs_worker_insert ON jobs;
DROP POLICY jobs_worker_update ON jobs;
DROP POLICY jobs_worker_select ON jobs;
DROP POLICY jobs_owner_select ON jobs;
DROP POLICY jobs_owner_insert ON jobs;
DROP POLICY deliveries_worker_select ON deliveries;
DROP POLICY sdk_health_worker_select ON sdk_health;
DROP POLICY events_worker_select ON events;
DROP POLICY delivery_calls_worker_select ON delivery_calls;
REVOKE ALL ON jobs, deliveries, delivery_calls, events, sdk_health FROM worker_core;
DROP INDEX jobs_dead;
DROP INDEX jobs_reclaim;
ALTER TABLE jobs DROP CONSTRAINT jobs_dead_has_ts, DROP CONSTRAINT jobs_leased_has_lease, DROP CONSTRAINT jobs_attempts,
  DROP CONSTRAINT jobs_last_error_len, DROP CONSTRAINT jobs_queue_name, DROP COLUMN completed_at, DROP COLUMN lease_id;
