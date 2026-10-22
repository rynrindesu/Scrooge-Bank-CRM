#!/bin/sh
# When the local PostgreSQL Docker container is first created, this script runs the team's database setup
# as the admin user: the schemas, roles and audit_log tables, then the local passwords. The SQL files are
# psql scripts (\ir and \getenv), so they are run with psql --file, from the folder mounted at /sql.
set -e

for file in setup-schemas.sql local-passwords.sql; do
    echo "Applying $file as $POSTGRES_USER"
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --file "/sql/$file"
done
