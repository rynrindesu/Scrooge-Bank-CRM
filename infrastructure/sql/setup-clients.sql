-- Run as the approved database administrator before client-service migrations.
-- Client-only bootstrap: schema, runtime login and shared-format audit table.
-- Safe to rerun for this layout; no passwords, data deletion or other schemas.
-- Existing incompatible ownership is rejected rather than silently transferred.
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT pg_advisory_xact_lock(301002);

DO $$
BEGIN
    IF current_user = 'clients_svc' OR session_user = 'clients_svc' THEN
        RAISE EXCEPTION 'Client setup requires the database administrator';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clients_svc') THEN
        CREATE ROLE clients_svc LOGIN;
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'clients_svc'
        AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'clients_svc must not hold database administration privileges';
    END IF;
    IF EXISTS (SELECT FROM pg_auth_members WHERE member = 'clients_svc'::regrole) THEN
        RAISE EXCEPTION 'clients_svc must not inherit or assume other database roles';
    END IF;
    IF EXISTS (SELECT FROM pg_database
        WHERE datname = current_database() AND datdba = 'clients_svc'::regrole)
        OR EXISTS (SELECT FROM pg_namespace
            WHERE nspname = 'clients' AND nspowner = 'clients_svc'::regrole)
        OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'clients' AND c.relowner = 'clients_svc'::regrole) THEN
        RAISE EXCEPTION 'clients_svc must not own the database, clients schema or its tables';
    END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS clients;
-- Replaces the old bootstrap's CREATE grant; migrations use an admin identity.
REVOKE ALL ON SCHEMA clients FROM PUBLIC, clients_svc;
GRANT USAGE ON SCHEMA clients TO clients_svc;
ALTER ROLE clients_svc SET search_path = clients;

CREATE TABLE IF NOT EXISTS clients.audit_log (
    log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    crud_action TEXT NOT NULL CHECK (crud_action IN ('Create', 'Read', 'Update', 'Delete')),
    entity_id TEXT NOT NULL,
    attribute_name TEXT,
    before_value TEXT,
    after_value TEXT,
    agent_id TEXT NOT NULL,
    date_time TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON clients.audit_log (entity_id);
CREATE INDEX IF NOT EXISTS audit_log_time_idx ON clients.audit_log (date_time);
REVOKE ALL ON clients.audit_log FROM PUBLIC, clients_svc;
GRANT INSERT, SELECT ON clients.audit_log TO clients_svc;
COMMIT;
