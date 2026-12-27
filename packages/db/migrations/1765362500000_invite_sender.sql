-- Up Migration
-- The confirmation mail names who added the address. worker_core may read ONE email: that of whoever added a still-pending
-- recipient of the project in its tenant ctx. No ctx, other project, already confirmed → no row (fail closed).
-- Expand only: run BEFORE the release that reads it. Query: loadInviterEmail (packages/db/src/alert-worker.ts).
CREATE POLICY users_worker_inviter ON users FOR SELECT TO worker_core USING (EXISTS (
  SELECT 1 FROM alert_recipients r WHERE r.created_by = users.id AND r.project_id = app_project_id() AND r.status = 'pending'));
GRANT SELECT (email) ON users TO worker_core;

-- Down Migration
REVOKE SELECT (email) ON users FROM worker_core;
DROP POLICY users_worker_inviter ON users;
