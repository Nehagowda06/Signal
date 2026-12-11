-- Up Migration
-- P1.9: own audit read. Expand-only: one grant, one SELECT policy, one index. The log stays append-only
-- (no UPDATE/DELETE grant, triggers unchanged). A user sees ONLY rows where they are the actor; no user ctx → no rows.
GRANT SELECT ON audit_log TO api;
CREATE POLICY audit_select_own ON audit_log FOR SELECT TO api USING (actor_user_id = app_user_id());
-- Query: listOwnAudit (WHERE actor_user_id = $1 AND id < $2 ORDER BY id DESC LIMIT $3).
CREATE INDEX audit_log_actor ON audit_log (actor_user_id, id DESC);

-- Down Migration
DROP INDEX audit_log_actor;
DROP POLICY audit_select_own ON audit_log;
REVOKE SELECT ON audit_log FROM api;
