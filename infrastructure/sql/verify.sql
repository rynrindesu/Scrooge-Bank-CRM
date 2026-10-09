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
