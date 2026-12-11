-- Up Migration
-- users.id = Supabase auth `sub` (uuid). We hold only email (display/alerts). No credentials here.
-- Tenant ctx: transaction-local `app.user_id`, set by packages/db withUserTx from the VERIFIED sub.
-- Unset/garbage ctx → NULL → no rows (fail closed). RLS FORCEd: also binds the table owner.
CREATE TABLE users (
  id         uuid PRIMARY KEY,
  email      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_len CHECK (email IS NULL OR char_length(email) BETWEEN 1 AND 320)
);
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_self ON users TO api
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT ON users TO api;
GRANT UPDATE (email, updated_at) ON users TO api;

-- Append-only: api gets INSERT only (no SELECT/UPDATE/DELETE); trigger blocks even the owner.
-- No FK to users: audit must outlive account deletion. No email/PII stored.
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  action        text NOT NULL,
  request_id    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_action_fmt CHECK (action ~ '^[a-z_]+\.[a-z_]+$' AND char_length(action) <= 64),
  CONSTRAINT audit_request_id_len CHECK (request_id IS NULL OR char_length(request_id) <= 64)
);
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_insert_self ON audit_log FOR INSERT TO api
  WITH CHECK (actor_user_id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT INSERT ON audit_log TO api;

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();

-- Down Migration
DROP TABLE audit_log;
DROP FUNCTION audit_log_immutable();
DROP TABLE users;
