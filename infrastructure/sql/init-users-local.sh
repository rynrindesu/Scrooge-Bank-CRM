#!/usr/bin/env bash
set -euo pipefail
# Docker's postgres entrypoint sources non-executable .sh files too.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 \
  --set=users_password="$USERS_DB_PASSWORD" <<'SQL'
CREATE ROLE users_svc LOGIN PASSWORD :'users_password';
CREATE SCHEMA users AUTHORIZATION users_svc;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE crm TO users_svc;
SQL
