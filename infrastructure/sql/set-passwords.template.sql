-- =====================================================================
-- set-passwords.sql: TEMPLATE ONLY. Never commit this file with real values.
-- In AWS: copy these lines into the RDS Query Editor, replace each
--   <...> with the "password" value from that service's Secrets Manager
--   secret (crm/db/<schema>), run, then close the tab without saving.
-- Locally: local-passwords.sql reads separate passwords from environment variables.
-- =====================================================================
ALTER ROLE users_svc PASSWORD '<password from crm/db/users>';
ALTER ROLE users_migrator PASSWORD '<password from separate migration-only secret>';
ALTER ROLE clients_svc PASSWORD '<password from crm/db/clients>';
ALTER ROLE transactions_svc PASSWORD '<password from crm/db/transactions>';
ALTER ROLE scoring_svc PASSWORD '<password from crm/db/scoring>';
ALTER ROLE interactions_svc PASSWORD '<password from crm/db/interactions>';
ALTER ROLE documents_svc PASSWORD '<password from crm/db/documents>';
