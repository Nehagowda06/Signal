-- Up Migration
-- P2.5: the dashboard reads the setting NAMES of the owner's own projects (user OK 2026-12-13). Without it, readiness run
-- from the dashboard saw no rows and reported `unknown` over the worker's answer. Read only; no value is ever stored (I3).

CREATE POLICY config_reports_owner_select ON config_reports FOR SELECT TO api
  USING (project_id IN (SELECT id FROM projects WHERE owner_id = app_user_id()));

-- Down Migration
DROP POLICY config_reports_owner_select ON config_reports;
