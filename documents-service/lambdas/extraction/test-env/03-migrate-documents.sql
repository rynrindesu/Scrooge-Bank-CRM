-- Runs only when PostgreSQL initializes an empty data directory. SQL files are
-- read by psql, so bind mounts do not need executable scripts or interpreters.
\set ON_ERROR_STOP on

-- Keep the current database; migrations must create tables as documents_svc.
\connect - documents_svc

BEGIN;
\i /migrations/documents/001_onboarding_job.sql
\i /migrations/documents/002_onboarding_job_back.sql
-- Add future documents migrations here in filename order.
COMMIT;
