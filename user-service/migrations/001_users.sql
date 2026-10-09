CREATE TABLE "user" (
  user_id uuid PRIMARY KEY,
  cognito_username text NOT NULL UNIQUE,
  first_name text NOT NULL CHECK (length(btrim(first_name)) BETWEEN 1 AND 100),
  last_name text NOT NULL CHECK (length(btrim(last_name)) BETWEEN 1 AND 100),
  email text NOT NULL CHECK (email = lower(email)),
  role text NOT NULL CHECK (role IN ('Admin', 'Agent')),
  is_root_admin boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Disabled')),
  disabled_reason text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES "user"(user_id),
  tokens_valid_after bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_root_admin OR (role = 'Admin' AND status = 'Active' AND created_by IS NULL)),
  CHECK ((status = 'Active' AND disabled_reason IS NULL) OR
         (status = 'Disabled' AND length(btrim(disabled_reason)) BETWEEN 1 AND 1000))
);
CREATE UNIQUE INDEX user_email_unique ON "user" (lower(email));
CREATE UNIQUE INDEX user_single_root ON "user" (is_root_admin) WHERE is_root_admin;
CREATE INDEX user_manager ON "user" (created_by, role, status);
<<<<<<< HEAD
-- Adopt only the legacy shared-setup audit shape, checked by the migration runner.
CREATE TABLE IF NOT EXISTS audit_log (
=======
CREATE TABLE audit_log (
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
  log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action text NOT NULL CHECK (crud_action IN ('Create','Read','Update','Delete')),
  entity_id text NOT NULL,
  attribute_name text,
  before_value text,
  after_value text,
  agent_id text NOT NULL,
  date_time timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_time ON audit_log(entity_id,date_time);
-- Durable operations contain no passwords, codes, or bearer/refresh tokens.
CREATE TABLE identity_job (
  job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('CREATE','DISABLE','SIGN_OUT')),
  actor_id uuid REFERENCES "user"(user_id),
  user_id uuid REFERENCES "user"(user_id),
  payload jsonb NOT NULL DEFAULT '{}',
  idempotency_key text UNIQUE,
  state text NOT NULL DEFAULT 'Pending' CHECK (state IN ('Pending','Complete')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX identity_job_pending_email ON identity_job(lower(payload->>'email'))
  WHERE kind='CREATE' AND state='Pending';
CREATE UNIQUE INDEX identity_job_root ON identity_job((payload->>'isRootAdmin'))
  WHERE kind='CREATE' AND payload->>'isRootAdmin'='true';
CREATE INDEX identity_job_pending ON identity_job(created_at) WHERE state='Pending';
CREATE TABLE audit_import_event (
  event_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_import_cursor (
  cursor_id text PRIMARY KEY,
  through_time timestamptz NOT NULL DEFAULT now() - interval '20 minutes',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO audit_import_cursor(cursor_id) VALUES ('cognito');
-- Shared rate limits work across ECS replicas. Values are hashes, not email addresses.
CREATE TABLE auth_rate_limit (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION reject_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Users must be disabled, never deleted'; END $$;
CREATE TRIGGER user_no_delete BEFORE DELETE ON "user"
  FOR EACH ROW EXECUTE FUNCTION reject_user_delete();
CREATE FUNCTION protect_user_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR
     NEW.cognito_username IS DISTINCT FROM OLD.cognito_username OR
     NEW.is_root_admin IS DISTINCT FROM OLD.is_root_admin OR
     NEW.role IS DISTINCT FROM OLD.role OR
     NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Identity, role and manager are immutable in this version';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER user_identity_guard BEFORE UPDATE ON "user"
  FOR EACH ROW EXECUTE FUNCTION protect_user_identity();
CREATE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Audit records are append-only'; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
