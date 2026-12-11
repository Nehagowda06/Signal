-- Up Migration
-- P1.6: the dashboard shows "alert not delivered". Expand-only: column grant, owner SELECT policy, one partial index.
-- api gets no write on the outbox and cannot read dedupe_key / provider_message_id. The outbox holds no address.
GRANT SELECT (id, project_id, recipient_id, incident_id, kind, status, last_error, snapshot, created_at, updated_at) ON email_outbox TO api;
CREATE POLICY email_outbox_owner_select ON email_outbox FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));
-- Query: listUndeliveredAlerts (WHERE project_id = $1 AND status IN (...) ORDER BY created_at DESC, id DESC, keyset).
CREATE INDEX email_outbox_undelivered ON email_outbox (project_id, created_at DESC, id DESC) WHERE status IN ('failed', 'cancelled');

-- Down Migration
DROP INDEX email_outbox_undelivered;
DROP POLICY email_outbox_owner_select ON email_outbox;
REVOKE SELECT (id, project_id, recipient_id, incident_id, kind, status, last_error, snapshot, created_at, updated_at) ON email_outbox FROM api;
