-- Local dev only: schema + role + audit_log setup.
-- Runs before the migration (02) and seed (04).

CREATE SCHEMA IF NOT EXISTS interactions;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'interactions_svc') THEN
    CREATE ROLE interactions_svc LOGIN PASSWORD 'localdev';
  END IF;
END
$$;

GRANT USAGE, CREATE ON SCHEMA interactions TO interactions_svc;
ALTER ROLE interactions_svc SET search_path = interactions;

CREATE TABLE IF NOT EXISTS interactions.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON interactions.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx   ON interactions.audit_log (date_time);
GRANT INSERT, SELECT ON interactions.audit_log TO interactions_svc;
