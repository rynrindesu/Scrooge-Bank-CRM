-- Run as the admin user after setup-schemas.sql and the passwords.
-- 1. Six schemas exist
SELECT schema_name FROM information_schema.schemata
WHERE schema_name IN ('users','clients','transactions','scoring','interactions','documents')
ORDER BY schema_name;

-- 2. Six service users exist and can log in
SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname LIKE '%\_svc' ORDER BY rolname;

-- 3. Each audit_log grants ONLY INSERT and SELECT to its service user
SELECT table_schema, grantee, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_name = 'audit_log' AND grantee LIKE '%\_svc'
GROUP BY table_schema, grantee ORDER BY table_schema;

-- 4. Users object ownership must be users_owner (not the runtime login).
SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='users' AND c.relkind IN ('r','p') ORDER BY c.relname;
SELECT pg_get_userbyid(nspowner) AS users_schema_owner FROM pg_namespace WHERE nspname='users';

-- 5. Runtime may append/read audit records, but cannot mutate/truncate/create/assume owner.
SELECT has_table_privilege('users_svc','users.audit_log','INSERT') AS audit_insert,
  has_table_privilege('users_svc','users.audit_log','SELECT') AS audit_select,
  has_table_privilege('users_svc','users.audit_log','UPDATE') AS audit_update,
  has_table_privilege('users_svc','users.audit_log','DELETE') AS audit_delete,
  has_table_privilege('users_svc','users.audit_log','TRUNCATE') AS audit_truncate,
  has_schema_privilege('users_svc','users','CREATE') AS schema_create,
  pg_has_role('users_svc','users_owner','MEMBER') AS runtime_owner_member;
SELECT name FROM users.schema_migration ORDER BY name;
