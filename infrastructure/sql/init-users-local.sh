#!/usr/bin/env bash
set -euo pipefail
# Manual wrapper for the same SQL used by Docker. Compose loads .sql directly
# because some Docker Desktop host mounts cannot execute shell initializers.
sql_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export USERS_SETUP_SQL="$sql_dir/setup-users.sql"
: "${USERS_DB_PASSWORD:?Set the runtime password}"
: "${USERS_MIGRATION_DB_PASSWORD:?Set a separate migration password}"
export USERS_DB_PASSWORD USERS_MIGRATION_DB_PASSWORD
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 \
  --file="$sql_dir/init-users-local.sql"
