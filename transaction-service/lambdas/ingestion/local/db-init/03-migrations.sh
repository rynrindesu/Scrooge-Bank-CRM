#!/bin/sh
# When the local PostgreSQL Docker container is first created, this script
# automatically runs all SQL migration files in /migrations.
# It runs them as transactions_svc so that this user owns the created tables.
set -e

for file in /migrations/*.sql; do
    echo "Applying $(basename "$file") as transactions_svc"
    psql -v ON_ERROR_STOP=1 --username transactions_svc --dbname "$POSTGRES_DB" --file "$file"
done
