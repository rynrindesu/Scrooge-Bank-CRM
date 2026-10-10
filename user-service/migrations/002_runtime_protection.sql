-- Runs as users_owner after administrator setup-users.sql has transferred ownership.
-- Applies to already-recorded 001 installations without changing their data.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS credentials_valid_after bigint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS audit_log_entity_time ON audit_log(entity_id,date_time);
CREATE OR REPLACE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Audit records are append-only'; END $$;
DROP TRIGGER IF EXISTS audit_append_only ON audit_log;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER user_no_truncate BEFORE TRUNCATE ON "user"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_user_delete();
REVOKE ALL ON ALL TABLES IN SCHEMA users FROM PUBLIC, users_svc;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA users FROM PUBLIC, users_svc;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA users FROM PUBLIC, users_svc;
-- Table-level REVOKE does not remove old column-level grants.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname,a.attname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='users' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
  LOOP
    EXECUTE format('REVOKE ALL (%I) ON users.%I FROM PUBLIC, users_svc',r.attname,r.relname);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON "user", identity_job TO users_svc;
GRANT SELECT, INSERT ON audit_log, audit_import_event TO users_svc;
GRANT SELECT, UPDATE ON audit_import_cursor TO users_svc;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_rate_limit TO users_svc;
-- schema_migration and trigger functions are deliberately not runtime-accessible.
