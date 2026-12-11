-- Up Migration
-- P1.6: alert recipients (verify/mute), rules, per-transition decisions, cooldowns, email outbox, suppression list,
-- inbound-webhook replay guard. Additive only (expand step); no existing table changes except new worker_core read access.

-- Tenant ctx for the public token flows (verify / mute link): set by packages/db only AFTER the signed token verified.
CREATE FUNCTION app_recipient_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT nullif(pg_catalog.current_setting('app.recipient_id', true), '')::uuid $$;
REVOKE ALL ON FUNCTION app_recipient_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_recipient_id() TO api;

-- ---- recipients ------------------------------------------------------------------------------------------
CREATE TABLE alert_recipients (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  email               text NOT NULL,
  status              text NOT NULL DEFAULT 'pending',
  -- Verification token = HMAC(server secret, id|nonce). The nonce alone is useless without the secret; rotated on
  -- use and on resend → single use, short TTL, revocable.
  verify_nonce        text NOT NULL,
  verify_expires_at   timestamptz NOT NULL,
  verify_window_start timestamptz NOT NULL, -- verification mails per recipient per day (I10: we are not a spam relay)
  verify_window_count integer NOT NULL DEFAULT 1,
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  verified_at         timestamptz,
  muted_at            timestamptz,
  UNIQUE (project_id, email),
  CONSTRAINT alert_recipients_email CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^[:space:][:cntrl:]<>",;]+@[^[:space:][:cntrl:]<>",;@]+$'),
  CONSTRAINT alert_recipients_status CHECK (status IN ('pending', 'verified', 'muted')),
  CONSTRAINT alert_recipients_nonce CHECK (verify_nonce ~ '^[0-9a-f]{64}$'),
  CONSTRAINT alert_recipients_window CHECK (verify_window_count >= 0)
);
-- Query: list recipients of a project (dashboard), notify planner (verified of a project).
CREATE INDEX alert_recipients_project ON alert_recipients (project_id, created_at, id);

-- Status changes only through a token ctx (app.recipient_id = this row): an owner (api, user ctx) can add/remove/resend
-- but can never mark an address verified or unmuted by himself, even if app code were buggy.
CREATE FUNCTION alert_recipient_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'api' AND NEW.status IS DISTINCT FROM OLD.status AND public.app_recipient_id() IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'recipient status changes only via signed token' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER alert_recipients_guard BEFORE UPDATE ON alert_recipients FOR EACH ROW EXECUTE FUNCTION alert_recipient_guard();

-- ---- rules (override rows only; absent row = default from code: live ON for the default kinds, test OFF) ---
CREATE TABLE alert_rules (
  environment_id uuid NOT NULL,
  project_id     uuid NOT NULL,
  kind           text NOT NULL,
  enabled        boolean NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_id, kind),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT alert_rules_kind CHECK (kind IN ('failed', 'signature_invalid', 'unverified', 'double_processed', 'incomplete', 'slow', 'env_mismatch',
    'outbound_no_timeout', 'outbound_timeout', 'outbound_http_error', 'outbound_slow'))
);

-- ---- decisions: exactly ONE per (incident, transition) → recovery exactly once, suppression visible --------
CREATE TABLE incident_alerts (
  incident_id    uuid NOT NULL,
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  transition     text NOT NULL,
  decision       text NOT NULL,
  recipients     integer NOT NULL DEFAULT 0,
  decided_at     timestamptz NOT NULL,
  PRIMARY KEY (incident_id, transition),
  FOREIGN KEY (incident_id, environment_id) REFERENCES incidents (id, environment_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  CONSTRAINT incident_alerts_transition CHECK (transition IN ('opened', 'resolved')),
  CONSTRAINT incident_alerts_decision CHECK (decision IN ('planned', 'rule_off', 'no_recipients', 'cooldown', 'capped', 'no_open_alert', 'not_alertable')),
  CONSTRAINT incident_alerts_recipients CHECK (recipients >= 0)
);

-- Cooldown per (environment, kind, subject): flapping incidents of one subject do not re-mail inside the window.
CREATE TABLE alert_cooldowns (
  environment_id uuid NOT NULL,
  project_id     uuid NOT NULL,
  kind           text NOT NULL,
  subject_key    text NOT NULL,
  last_alert_at  timestamptz NOT NULL,
  PRIMARY KEY (environment_id, kind, subject_key),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);

-- ---- outbox: one row per (message, recipient). No address, no body: address from recipients, body rendered from `snapshot`.
CREATE TABLE email_outbox (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  recipient_id        uuid NOT NULL REFERENCES alert_recipients (id) ON DELETE CASCADE,
  incident_id         uuid REFERENCES incidents (id) ON DELETE SET NULL,
  kind                text NOT NULL,
  dedupe_key          text NOT NULL UNIQUE, -- I4/I10: same alert never queued twice
  status              text NOT NULL DEFAULT 'pending',
  attempts            integer NOT NULL DEFAULT 0,
  -- Frozen at plan time (scrubbed, small): retries render the SAME body (provider idempotency key requires it).
  snapshot            jsonb NOT NULL,
  last_error          text,
  provider_message_id text,
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL,
  updated_at          timestamptz NOT NULL,
  CONSTRAINT email_outbox_kind CHECK (kind IN ('opened', 'resolved', 'test', 'verify')),
  CONSTRAINT email_outbox_status CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  CONSTRAINT email_outbox_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT email_outbox_snapshot_size CHECK (octet_length(snapshot::text) <= 8192),
  CONSTRAINT email_outbox_error_len CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  CONSTRAINT email_outbox_provider_len CHECK (provider_message_id IS NULL OR char_length(provider_message_id) <= 200),
  CONSTRAINT email_outbox_dedupe_len CHECK (char_length(dedupe_key) <= 200)
);
-- Query: per-project send cap (count of alert mails created in the last 24 h, not cancelled).
CREATE INDEX email_outbox_cap ON email_outbox (project_id, created_at) WHERE kind <> 'verify' AND status <> 'cancelled';
-- Query: global send cap (count sent in the last 24 h).
CREATE INDEX email_outbox_sent ON email_outbox (sent_at) WHERE status = 'sent';
-- FK cascade lookups (recipient removal, incident purge).
CREATE INDEX email_outbox_recipient ON email_outbox (recipient_id);
CREATE INDEX email_outbox_incident ON email_outbox (incident_id) WHERE incident_id IS NOT NULL;

-- ---- global (non-tenant) tables: suppression list + inbound webhook replay guard -------------------------------
CREATE TABLE email_suppressions (
  email      text PRIMARY KEY,
  reason     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_suppressions_email CHECK (email = lower(email) AND char_length(email) <= 254),
  CONSTRAINT email_suppressions_reason CHECK (reason IN ('bounce', 'complaint'))
);
CREATE TABLE inbound_webhook_events (
  provider    text NOT NULL,
  event_id    text NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (provider, event_id),
  CONSTRAINT inbound_webhook_events_len CHECK (char_length(provider) <= 40 AND char_length(event_id) <= 200)
);

-- Dashboard shows "suppressed" without exposing the cross-tenant list: boolean per exact address only.
CREATE FUNCTION is_email_suppressed(addr text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT EXISTS (SELECT 1 FROM public.email_suppressions WHERE email = pg_catalog.lower(addr)) $$;
REVOKE ALL ON FUNCTION is_email_suppressed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_email_suppressed(text) TO api, worker_core;

-- ---- RLS -------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['alert_recipients', 'alert_rules', 'incident_alerts', 'alert_cooldowns', 'email_outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- recipients: owner (dashboard ctx) full CRUD of own projects; token ctx touches exactly its one row.
CREATE POLICY alert_recipients_select ON alert_recipients FOR SELECT TO api
  USING (id = app_recipient_id() OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_recipients_insert ON alert_recipients FOR INSERT TO api
  WITH CHECK (created_by = app_user_id() AND project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_recipients_update ON alert_recipients FOR UPDATE TO api
  USING (id = app_recipient_id() OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (id = app_recipient_id() OR project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_recipients_delete ON alert_recipients FOR DELETE TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_recipients_worker ON alert_recipients FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT, INSERT, DELETE ON alert_recipients TO api;
GRANT UPDATE (status, verified_at, muted_at, verify_nonce, verify_expires_at, verify_window_start, verify_window_count) ON alert_recipients TO api;
GRANT SELECT ON alert_recipients TO worker_core;

-- rules: owner reads/writes; worker reads in project ctx.
CREATE POLICY alert_rules_owner_select ON alert_rules FOR SELECT TO api USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_rules_owner_insert ON alert_rules FOR INSERT TO api WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_rules_owner_update ON alert_rules FOR UPDATE TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
CREATE POLICY alert_rules_worker ON alert_rules FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT, INSERT ON alert_rules TO api;
GRANT UPDATE (enabled, updated_at) ON alert_rules TO api;
GRANT SELECT ON alert_rules TO worker_core;

-- decisions / cooldowns / outbox: worker (project ctx) only. Outbox SELECT is cross-project (counts for the global cap):
-- it holds no address and no body.
CREATE POLICY incident_alerts_worker ON incident_alerts FOR ALL TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT ON incident_alerts TO worker_core;
CREATE POLICY alert_cooldowns_worker ON alert_cooldowns FOR ALL TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT ON alert_cooldowns TO worker_core;
GRANT UPDATE (last_alert_at) ON alert_cooldowns TO worker_core;
CREATE POLICY email_outbox_worker_select ON email_outbox FOR SELECT TO worker_core USING (true);
CREATE POLICY email_outbox_worker_insert ON email_outbox FOR INSERT TO worker_core WITH CHECK (project_id = app_project_id());
CREATE POLICY email_outbox_worker_update ON email_outbox FOR UPDATE TO worker_core
  USING (project_id = app_project_id()) WITH CHECK (project_id = app_project_id());
GRANT SELECT, INSERT ON email_outbox TO worker_core;
GRANT UPDATE (status, attempts, last_error, provider_message_id, sent_at, updated_at) ON email_outbox TO worker_core;

-- worker_core: names for the email (project name, environment kind), own project only.
CREATE POLICY projects_worker_select ON projects FOR SELECT TO worker_core USING (id = app_project_id());
GRANT SELECT (id, name) ON projects TO worker_core;
CREATE POLICY environments_worker_select ON environments FOR SELECT TO worker_core USING (project_id = app_project_id());
GRANT SELECT (id, project_id, kind) ON environments TO worker_core;

-- Global tables: no tenant column, no RLS; privileges are the boundary. api inserts (bounce webhook), worker reads.
GRANT INSERT ON email_suppressions, inbound_webhook_events TO api;
GRANT SELECT ON email_suppressions TO worker_core;

-- Supabase Data API roles: nothing. No-op on plain Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.alert_recipients, public.alert_rules, public.incident_alerts, public.alert_cooldowns, public.email_outbox, public.email_suppressions, public.inbound_webhook_events FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.app_recipient_id(), public.is_email_suppressed(text), public.alert_recipient_guard() FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Down Migration
DROP TABLE inbound_webhook_events;
DROP TABLE email_outbox;
DROP TABLE alert_cooldowns;
DROP TABLE incident_alerts;
DROP TABLE alert_rules;
DROP TABLE alert_recipients;
DROP TABLE email_suppressions;
DROP FUNCTION is_email_suppressed(text);
DROP FUNCTION alert_recipient_guard();
DROP FUNCTION app_recipient_id();
DROP POLICY environments_worker_select ON environments;
DROP POLICY projects_worker_select ON projects;
REVOKE SELECT (id, name) ON projects FROM worker_core;
REVOKE SELECT (id, project_id, kind) ON environments FROM worker_core;
