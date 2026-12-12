-- Up Migration
-- P2.6: monitors.kind. 'http' = the API health monitor (P1.7). 'endpoint_probe' = one GET at the user's declared webhook URL,
-- used only by the "webhook not triggering" diagnosis: it never opens a monitor_down incident and never alerts.
-- Expand-only: one column with a constant default (existing rows become 'http', no rewrite), one CHECK, one partial unique index.
ALTER TABLE monitors ADD COLUMN kind text NOT NULL DEFAULT 'http';
ALTER TABLE monitors ADD CONSTRAINT monitors_kind CHECK (kind IN ('http', 'endpoint_probe'));

-- At most one probe per environment (the diagnosis reads "the" probe). Query: probe lookup by environment_id.
CREATE UNIQUE INDEX monitors_probe_env ON monitors (environment_id) WHERE kind = 'endpoint_probe';

-- The owner may set the kind at INSERT only. It is never updatable: a monitor cannot turn into a probe or back.
GRANT INSERT (kind) ON monitors TO api;

-- Down Migration
DROP INDEX monitors_probe_env;
DELETE FROM monitors WHERE kind = 'endpoint_probe';
ALTER TABLE monitors DROP CONSTRAINT monitors_kind;
ALTER TABLE monitors DROP COLUMN kind;
