-- Clear all seeded data from the shared local database (port 5432).
-- Run as a superuser (postgres). Does NOT drop tables or schemas.
-- Disables delete-prevention triggers on clients tables before truncating.

-- ── clients ─────────────────────────────────────────────────────────────────
ALTER TABLE clients.client          DISABLE TRIGGER client_before_truncate;
ALTER TABLE clients.account         DISABLE TRIGGER account_before_truncate;
ALTER TABLE clients.client_document DISABLE TRIGGER client_document_before_truncate;

TRUNCATE
  clients.client_document,
  clients.account,
  clients.client,
  clients.command_result,
  clients.audit_log
CASCADE;

ALTER TABLE clients.client          ENABLE TRIGGER client_before_truncate;
ALTER TABLE clients.account         ENABLE TRIGGER account_before_truncate;
ALTER TABLE clients.client_document ENABLE TRIGGER client_document_before_truncate;

-- ── transactions ─────────────────────────────────────────────────────────────
TRUNCATE
  transactions.transaction,
  transactions.ingestion_batch,
  transactions.audit_log
CASCADE;

-- ── interactions ─────────────────────────────────────────────────────────────
TRUNCATE
  interactions.task,
  interactions.interaction,
  interactions.client_goal,
  interactions.client_insight,
  interactions.idempotency_key,
  interactions.audit_log
CASCADE;

-- ── documents (onboarding jobs only — safe to skip if unused) ────────────────
TRUNCATE
  documents.onboarding_job,
  documents.audit_log
CASCADE;
