-- documents-service: onboarding_job (Feature 6, IDT-104)
--
-- One row per AI-assisted onboarding attempt. A job exists before any client
-- does: the agent starts it, uploads an ID image to
-- s3://crm-client-documents-<acct>/onboarding/{jobId}/..., the crm-extraction
-- Lambda fills in the draft, and the agent confirms or discards it.
--
-- Runs as documents_svc, whose search_path is the documents schema. The schema,
-- the user and audit_log come from infrastructure/sql/setup-schemas.sql.
--
-- Status lifecycle: Open -> ExtractionPending -> ManualReview | ExtractionReady -> Confirmed.
-- A job can move to Discarded from any non-terminal status. Confirmed and
-- Discarded are terminal.

CREATE TABLE onboarding_job (
  job_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type           text NOT NULL CHECK (doc_type IN ('NRIC', 'Passport')),
  s3_object_key      text NOT NULL,
  manual_fields      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- { "<field>": { "value": "...", "confidence": 98.5 } }; set by crm-extraction
  extracted_fields   jsonb,
  overall_confidence numeric(5,2) CHECK (overall_confidence BETWEEN 0 AND 100),
  status             text NOT NULL DEFAULT 'Open' CHECK (status IN (
                       'Open', 'ExtractionPending', 'ManualReview',
                       'ExtractionReady', 'Confirmed', 'Discarded')),
  -- Why extraction fell back to manual entry (unreadable file, Textract failure)
  extraction_error   text,
  discarded_reason   text,
  -- Set once client-service has created the client. Plain uuid, no foreign key:
  -- clients live in another service's schema (STD-DB-05).
  client_id          uuid,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  confirmed_at       timestamptz,
  discarded_at       timestamptz,

  -- The upload always lives under this job's own prefix.
  CONSTRAINT onboarding_job_key_matches_job
    CHECK (s3_object_key LIKE 'onboarding/' || job_id::text || '/_%'),
  -- Discarded needs a reason and a timestamp. The explicit IS NOT NULL matters:
  -- length(btrim(NULL)) is NULL, and a CHECK that evaluates to NULL passes.
  CONSTRAINT onboarding_job_discard_complete
    CHECK (status <> 'Discarded'
           OR (discarded_reason IS NOT NULL AND length(btrim(discarded_reason)) > 0
               AND discarded_at IS NOT NULL)),
  -- Confirmed only after client-service returned a clientId.
  CONSTRAINT onboarding_job_confirm_complete
    CHECK (status <> 'Confirmed' OR (client_id IS NOT NULL AND confirmed_at IS NOT NULL)),
  -- A job is confirmed or discarded, never both.
  CONSTRAINT onboarding_job_single_outcome
    CHECK (confirmed_at IS NULL OR discarded_at IS NULL)
);

-- "Pending verification" dashboard: an agent's jobs filtered by status (IDT-95).
CREATE INDEX onboarding_job_created_by_status ON onboarding_job (created_by, status);
