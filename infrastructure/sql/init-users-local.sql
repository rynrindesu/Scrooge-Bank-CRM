-- Docker first-install entrypoint. psql reads SQL even on noexec host mounts.
\getenv setup_path USERS_SETUP_SQL
\i :setup_path
\getenv users_password USERS_DB_PASSWORD
\getenv migration_password USERS_MIGRATION_DB_PASSWORD
ALTER ROLE users_svc PASSWORD :'users_password';
ALTER ROLE users_migrator PASSWORD :'migration_password';
