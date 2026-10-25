-- Apply documents migrations as their owning role without executing a host-mounted script.
\set ON_ERROR_STOP on
\getenv documents_db POSTGRES_DB
\connect :documents_db documents_svc
\i /migrations/documents/001_onboarding_job.sql
\i /migrations/documents/002_onboarding_job_back.sql
