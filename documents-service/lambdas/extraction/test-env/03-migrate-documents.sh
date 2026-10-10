#!/usr/bin/env bash
# Runs once, when the test Postgres container is first created, after the team's
# setup-schemas.sql. Applies documents-service migrations in order as documents_svc,
# the same user that owns these tables in AWS.
set -euo pipefail
for f in /migrations/documents/*.sql; do
  echo "Applying $(basename "$f") as documents_svc"
  psql -v ON_ERROR_STOP=1 --username documents_svc --dbname "$POSTGRES_DB" -f "$f"
done
