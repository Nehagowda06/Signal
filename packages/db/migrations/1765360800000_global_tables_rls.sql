-- Up Migration
-- Fix: the two global tables from P1.6 (email_suppressions, inbound_webhook_events) had no RLS and no policies. Supabase's
-- `ensure_rls` event trigger enables RLS on every new public table, which with zero policies is default-deny: the signed
-- bounce webhook (api INSERT) and the worker (SELECT) would fail there while passing on plain Postgres. Same class of
-- problem as migration 3 (pgmigrations). Make it explicit so both environments behave the same. Expand-only: no data change.
-- Not FORCE: the owner (migrator, SECURITY DEFINER is_email_suppressed) keeps reading; the app roles are bound by the policies.

ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_webhook_events ENABLE ROW LEVEL SECURITY;

-- Same privileges as P1.6 granted, now as policies: api writes (bounce webhook), worker_core reads suppressions.
CREATE POLICY email_suppressions_api_insert ON email_suppressions FOR INSERT TO api WITH CHECK (true);
CREATE POLICY email_suppressions_worker_select ON email_suppressions FOR SELECT TO worker_core USING (true);
CREATE POLICY inbound_webhook_events_api_insert ON inbound_webhook_events FOR INSERT TO api WITH CHECK (true);

-- Down Migration
DROP POLICY inbound_webhook_events_api_insert ON inbound_webhook_events;
DROP POLICY email_suppressions_worker_select ON email_suppressions;
DROP POLICY email_suppressions_api_insert ON email_suppressions;
ALTER TABLE inbound_webhook_events DISABLE ROW LEVEL SECURITY;
ALTER TABLE email_suppressions DISABLE ROW LEVEL SECURITY;
