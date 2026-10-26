#!/usr/bin/env bash
# Runs once, when the test Postgres container is first created, after the team's
# setup-schemas.sql. Applies scoring-service migrations in order as scoring_svc,
# the same user that owns these tables in AWS.
set -euo pipefail
for f in /migrations/scoring/*.sql; do
  echo "Applying $(basename "$f") as scoring_svc"
  psql -v ON_ERROR_STOP=1 --username scoring_svc --dbname "$POSTGRES_DB" -f "$f"
done
