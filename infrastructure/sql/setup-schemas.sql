-- =====================================================================
-- infrastructure/sql/setup-schemas.sql
-- Run ONCE as the Aurora admin user, after the crm-database stack is deployed.
-- Creates, for each service: its schema, its database user (<schema>_svc),
-- its audit_log table, and the grants.
--
-- Contains NO passwords. Roles are created without one; set each password
-- separately from its Secrets Manager secret (see set-passwords.sql), and
-- never commit real passwords.
--
-- Rules this enforces:
--   * each service user can only use its own schema
--   * each service user can create its own tables via migrations
--   * audit_log is owned by the admin; services may only INSERT and SELECT
--     , so audit rows can't be edited or deleted
-- =====================================================================

-- ---------- users ----------
CREATE SCHEMA IF NOT EXISTS users;
CREATE ROLE users_svc LOGIN;
GRANT USAGE, CREATE ON SCHEMA users TO users_svc;
ALTER ROLE users_svc SET search_path = users;

CREATE TABLE IF NOT EXISTS users.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON users.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON users.audit_log (date_time);
GRANT INSERT, SELECT ON users.audit_log TO users_svc;

-- ---------- clients ----------
CREATE SCHEMA IF NOT EXISTS clients;
CREATE ROLE clients_svc LOGIN;
GRANT USAGE, CREATE ON SCHEMA clients TO clients_svc;
ALTER ROLE clients_svc SET search_path = clients;

CREATE TABLE IF NOT EXISTS clients.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON clients.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON clients.audit_log (date_time);
GRANT INSERT, SELECT ON clients.audit_log TO clients_svc;

-- ---------- transactions ----------
CREATE SCHEMA IF NOT EXISTS transactions;
CREATE ROLE transactions_svc LOGIN;
GRANT USAGE, CREATE ON SCHEMA transactions TO transactions_svc;
ALTER ROLE transactions_svc SET search_path = transactions;

CREATE TABLE IF NOT EXISTS transactions.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON transactions.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON transactions.audit_log (date_time);
GRANT INSERT, SELECT ON transactions.audit_log TO transactions_svc;

-- ---------- scoring ----------
CREATE SCHEMA IF NOT EXISTS scoring;
CREATE ROLE scoring_svc LOGIN;
GRANT USAGE, CREATE ON SCHEMA scoring TO scoring_svc;
ALTER ROLE scoring_svc SET search_path = scoring;

CREATE TABLE IF NOT EXISTS scoring.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON scoring.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON scoring.audit_log (date_time);
GRANT INSERT, SELECT ON scoring.audit_log TO scoring_svc;

-- ---------- interactions ----------
CREATE SCHEMA IF NOT EXISTS interactions;
CREATE ROLE interactions_svc LOGIN;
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
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON interactions.audit_log (date_time);
GRANT INSERT, SELECT ON interactions.audit_log TO interactions_svc;

-- ---------- documents ----------
CREATE SCHEMA IF NOT EXISTS documents;
CREATE ROLE documents_svc LOGIN;
GRANT USAGE, CREATE ON SCHEMA documents TO documents_svc;
ALTER ROLE documents_svc SET search_path = documents;

CREATE TABLE IF NOT EXISTS documents.audit_log (
  log_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crud_action    text NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
  entity_id      text NOT NULL,
  attribute_name text,
  before_value   text,
  after_value    text,
  agent_id       text NOT NULL,
  date_time      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON documents.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON documents.audit_log (date_time);
GRANT INSERT, SELECT ON documents.audit_log TO documents_svc;
