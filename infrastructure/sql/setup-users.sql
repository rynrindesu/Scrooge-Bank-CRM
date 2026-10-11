-- Run as database administrator, before user-service migrations (fresh or existing DB).
-- No passwords, data deletion, or cross-schema ownership changes. Safe to rerun.
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT pg_advisory_xact_lock(301001);
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='users_owner') THEN CREATE ROLE users_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='users_migrator') THEN CREATE ROLE users_migrator LOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='users_svc') THEN CREATE ROLE users_svc LOGIN; END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('users_owner','users_migrator','users_svc')
    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Users roles must not hold cluster administration privileges';
  END IF;
  IF EXISTS (SELECT FROM pg_auth_members WHERE member='users_svc'::regrole) THEN
    RAISE EXCEPTION 'Remove users_svc role memberships before setup; runtime must not inherit or SET ROLE';
  END IF;
  IF EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba='users_svc'::regrole) THEN
    RAISE EXCEPTION 'Transfer database ownership away from users_svc before setup';
  END IF;
END $$;
ALTER ROLE users_owner NOLOGIN;
ALTER ROLE users_migrator NOINHERIT;
GRANT users_owner TO users_migrator;
-- The deploying administrator must be allowed to transfer objects to users_owner
-- on Aurora, where its account is not a PostgreSQL superuser.
GRANT users_owner TO CURRENT_USER;
CREATE SCHEMA IF NOT EXISTS users AUTHORIZATION users_owner;
ALTER SCHEMA users OWNER TO users_owner;
REVOKE ALL ON SCHEMA users FROM PUBLIC, users_svc;
GRANT USAGE ON SCHEMA users TO users_svc;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER ROLE users_svc SET search_path = users;
ALTER ROLE users_migrator SET search_path = users;
-- Covers the existing runtime-owned 001 installation and the old shared setup's
-- administrator-owned audit_log. Never use REASSIGN OWNED across the database.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='users' AND c.relkind IN ('r','p','S','v','m','f')
  LOOP
    EXECUTE format('ALTER %s users.%I OWNER TO users_owner',
      CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
        WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,r.relname);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='users' AND p.prokind='f'
  LOOP EXECUTE format('ALTER FUNCTION %s OWNER TO users_owner',r.signature); END LOOP;
END $$;
-- Future functions should not be executable by PUBLIC. Migrations grant explicitly.
ALTER DEFAULT PRIVILEGES FOR ROLE users_owner IN SCHEMA users REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
COMMIT;
