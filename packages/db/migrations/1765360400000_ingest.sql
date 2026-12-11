-- Up Migration
-- P1.3: ingest model (docs/event-state.md). Every table: project_id + environment_id (composite FK, I1),
-- RLS FORCE. Ingest ctx (app.project_id, set only after API-key auth) writes; owners read via app.user_id.

-- Pure merge helpers (commutative ranks). search_path pinned.
CREATE FUNCTION outcome_rank(o text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
  AS $$ SELECT CASE o WHEN 'failed' THEN 3 WHEN 'processed' THEN 2 WHEN 'skipped_duplicate' THEN 1 ELSE 0 END $$;
CREATE FUNCTION signature_rank(s text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
  AS $$ SELECT CASE s WHEN 'invalid' THEN 3 WHEN 'valid' THEN 2 ELSE 1 END $$;
-- boolean "smallest wins" (false < true); NULL = absent.
CREATE FUNCTION bool_min(a boolean, b boolean) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
  AS $$ SELECT CASE WHEN a IS NULL THEN b WHEN b IS NULL THEN a ELSE a AND b END $$;

-- One row per handler run (and per rejection). Key (environment_id, delivery_id) = SDK UUID.
CREATE TABLE deliveries (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL,
  environment_id       uuid NOT NULL,
  delivery_id          uuid NOT NULL,
  provider             text NOT NULL,
  event_id             text,
  event_type           text,
  livemode             boolean,
  object_type          text,
  object_id            text,
  signature            text NOT NULL DEFAULT 'not_checked',
  reject_reason        text,
  outcome              text,
  http_status_returned smallint,
  duration_ms          integer,
  error_code           text,
  error_class          text,
  error_message        text,
  steps                jsonb,
  finish_canon         text, -- sha256 of canonical finish payload: deterministic tie-break
  started_at           timestamptz, -- client clock: untrusted, display only (I13)
  clock_suspect        boolean NOT NULL DEFAULT false,
  sdk_version          text,
  sdk_runtime          text,
  sdk_instance         uuid,
  release              text,
  deploy_env           text,
  synthetic            boolean NOT NULL DEFAULT false,
  conflict             boolean NOT NULL DEFAULT false,
  env_mismatch         boolean NOT NULL DEFAULT false, -- livemode contradicts key env (I2): flagged, never rerouted
  first_received_at    timestamptz NOT NULL,
  last_received_at     timestamptz NOT NULL,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  UNIQUE (environment_id, delivery_id), -- I4: dedupe by constraint
  CONSTRAINT deliveries_provider CHECK (provider ~ '^(stripe|resend|github|custom:[a-z0-9][a-z0-9_-]{0,39})$'),
  CONSTRAINT deliveries_signature CHECK (signature IN ('valid', 'invalid', 'not_checked')),
  CONSTRAINT deliveries_outcome CHECK (outcome IS NULL OR outcome IN ('failed', 'processed', 'skipped_duplicate')),
  CONSTRAINT deliveries_steps CHECK (steps IS NULL OR (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) <= 20)),
  CONSTRAINT deliveries_msg_len CHECK (error_message IS NULL OR char_length(error_message) <= 500),
  CONSTRAINT deliveries_event_id_len CHECK (event_id IS NULL OR char_length(event_id) <= 100)
);
-- Query: event-level aggregation + trust refresh (valid deliveries of one event).
CREATE INDEX deliveries_event ON deliveries (environment_id, provider, event_id) WHERE event_id IS NOT NULL;
-- Query: dashboard list newest first / sweeper in_progress scan (P1.5/P1.8).
CREATE INDEX deliveries_recent ON deliveries (environment_id, first_received_at DESC);

-- Outbound-call summaries of a delivery (host only). Union by seq; smallest canon wins on conflict.
CREATE TABLE delivery_calls (
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  delivery_id    uuid NOT NULL,
  seq            smallint NOT NULL,
  method         text NOT NULL,
  host           text NOT NULL,
  status         smallint,
  ms             integer NOT NULL,
  timeout_set    boolean NOT NULL,
  outcome        text NOT NULL,
  content_class  text,
  size           integer,
  label          text,
  canon          text NOT NULL,
  conflict       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (environment_id, delivery_id, seq),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, delivery_id) REFERENCES deliveries (environment_id, delivery_id) ON DELETE CASCADE,
  CONSTRAINT delivery_calls_seq CHECK (seq BETWEEN 0 AND 49)
);

-- Provider event. DERIVED from deliveries with signature=valid (refresh under per-event advisory lock):
-- invalid/unchecked deliveries never create or modify it (I5), so forged ids cannot poison a real event.
CREATE TABLE events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider       text NOT NULL,
  event_id       text NOT NULL,
  trust          text NOT NULL DEFAULT 'verified',
  event_type     text,
  livemode       boolean,
  object_type    text,
  object_id      text,
  created_at     timestamptz NOT NULL,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  UNIQUE (environment_id, provider, event_id, trust),
  CONSTRAINT events_trust CHECK (trust = 'verified')
);

-- Per SDK process health. Counters are cumulative per instance → merge by GREATEST (idempotent, order-free).
CREATE TABLE sdk_health (
  project_id      uuid NOT NULL,
  environment_id  uuid NOT NULL,
  sdk_instance    uuid NOT NULL,
  dropped         integer NOT NULL,
  retried         integer NOT NULL,
  last_error_code text,
  updated_at      timestamptz NOT NULL,
  PRIMARY KEY (environment_id, sdk_instance),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);

-- Per-project daily usage/visibility counters (I14: drops and quota hits are never silent).
CREATE TABLE daily_usage (
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  day                 date NOT NULL,
  deliveries          integer NOT NULL DEFAULT 0, -- NEW deliveries only (first insert, I4)
  stripped_fields     integer NOT NULL DEFAULT 0,
  rejected_records    integer NOT NULL DEFAULT 0,
  quota_hits          integer NOT NULL DEFAULT 0,
  event_type_overflow integer NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, day)
);

-- Distinct (provider, event_type) per project: cardinality cap (I14). Overflow → '__other'.
CREATE TABLE event_types (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  provider   text NOT NULL,
  event_type text NOT NULL,
  PRIMARY KEY (project_id, provider, event_type)
);

-- Outbox: detection job enqueued in the SAME tx as the data (I7). Minimal now; leasing/workers = P1.5.
CREATE TABLE jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  queue          text NOT NULL,
  payload        jsonb NOT NULL, -- ids only, never telemetry content
  dedupe_key     text NOT NULL,
  status         text NOT NULL DEFAULT 'pending',
  run_after      timestamptz NOT NULL,
  attempts       integer NOT NULL DEFAULT 0,
  max_attempts   integer NOT NULL DEFAULT 5,
  leased_until   timestamptz,
  leased_by      text,
  last_error     text,
  dead_at        timestamptz,
  created_at     timestamptz NOT NULL,
  CONSTRAINT jobs_status CHECK (status IN ('pending', 'leased', 'done', 'dead'))
);
-- I4/I7: at most one pending job per (queue, dedupe_key).
CREATE UNIQUE INDEX jobs_pending_dedupe ON jobs (queue, dedupe_key) WHERE status = 'pending';
-- Query: worker claim (P1.5): oldest runnable pending job.
CREATE INDEX jobs_claim ON jobs (queue, run_after) WHERE status = 'pending';

-- RLS: ingest ctx writes own project only; owners read. FORCE binds the table owner too.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'delivery_calls', 'events', 'sdk_health', 'daily_usage', 'event_types', 'jobs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR INSERT TO api WITH CHECK (project_id = app_project_id())$p$, t || '_ingest_insert', t);
  END LOOP;
  -- Ingest needs to read its own rows (merge + FOR UPDATE); owners read via dashboard ctx.
  FOREACH t IN ARRAY ARRAY['deliveries', 'delivery_calls', 'events', 'sdk_health', 'daily_usage', 'event_types'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON %I FOR SELECT TO api
      USING (project_id = app_project_id() OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))$p$, t || '_select', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['deliveries', 'delivery_calls', 'events', 'sdk_health', 'daily_usage'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON %I FOR UPDATE TO api
      USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id())$p$, t || '_ingest_update', t);
  END LOOP;
  CREATE POLICY events_ingest_delete ON events FOR DELETE TO api USING (project_id = app_project_id());
  -- jobs: api can only enqueue (no read). Worker policies arrive with P1.5.
END $$;

GRANT SELECT, INSERT, UPDATE ON deliveries, delivery_calls, events, sdk_health, daily_usage TO api;
GRANT DELETE ON events TO api;
GRANT SELECT, INSERT ON event_types TO api;
-- ON CONFLICT inference on the partial dedupe index needs column SELECT: only (queue, dedupe_key, status), own project.
GRANT INSERT ON jobs TO api;
GRANT SELECT (queue, dedupe_key, status) ON jobs TO api;
CREATE POLICY jobs_ingest_select ON jobs FOR SELECT TO api USING (project_id = app_project_id());
REVOKE ALL ON FUNCTION outcome_rank(text), signature_rank(text), bool_min(boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outcome_rank(text), signature_rank(text), bool_min(boolean, boolean) TO api, worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.deliveries, public.delivery_calls, public.events, public.sdk_health, public.daily_usage, public.event_types, public.jobs FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.outcome_rank(text), public.signature_rank(text), public.bool_min(boolean, boolean) FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE jobs;
DROP TABLE event_types;
DROP TABLE daily_usage;
DROP TABLE sdk_health;
DROP TABLE events;
DROP TABLE delivery_calls;
DROP TABLE deliveries;
DROP FUNCTION bool_min(boolean, boolean);
DROP FUNCTION signature_rank(text);
DROP FUNCTION outcome_rank(text);
