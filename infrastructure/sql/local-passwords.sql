-- psql only. Populate these environment variables interactively; no committed passwords.
-- For existing volumes this explicitly changes passwords; setup-users.sql never does.
\getenv users_password USERS_DB_PASSWORD
\getenv migration_password USERS_MIGRATION_DB_PASSWORD
\getenv clients_password CLIENTS_DB_PASSWORD
\getenv transactions_password TRANSACTIONS_DB_PASSWORD
\getenv scoring_password SCORING_DB_PASSWORD
\getenv interactions_password INTERACTIONS_DB_PASSWORD
\getenv documents_password DOCUMENTS_DB_PASSWORD
ALTER ROLE users_svc PASSWORD :'users_password';
ALTER ROLE users_migrator PASSWORD :'migration_password';
ALTER ROLE clients_svc PASSWORD :'clients_password';
ALTER ROLE transactions_svc PASSWORD :'transactions_password';
ALTER ROLE scoring_svc PASSWORD :'scoring_password';
ALTER ROLE interactions_svc PASSWORD :'interactions_password';
ALTER ROLE documents_svc PASSWORD :'documents_password';
