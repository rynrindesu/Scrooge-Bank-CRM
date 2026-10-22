-- One row per file the ingestion Lambda processed (or tried to process).

-- Creates the ingestion_batch table to track each CSV ingestion attempt.
-- Records the source file, execution status, processing counts, rejected
-- records, and errors for monitoring, auditing, and recovery.

-- The checksum supports detection of previously processed files.

CREATE TABLE transactions.ingestion_batch (
  batch_id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  source_file       text,                       -- S3 object key, null if the file never reached S3
  start_time        timestamptz NOT NULL,
  end_time          timestamptz NOT NULL,
  status            text        NOT NULL,
  records_processed integer     NOT NULL DEFAULT 0,
  records_accepted  integer     NOT NULL DEFAULT 0,
  records_rejected  integer     NOT NULL DEFAULT 0,
  rejection_details jsonb       NOT NULL DEFAULT '[]'::jsonb,  -- per-record reasons
  error_message     text,                       -- safe text only: connection failures, exceptions
  triggered_by      text        NOT NULL,
  checksum          text,                       -- SHA-256 hex of the source file, null if it was never read
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ingestion_batch_status_check
    CHECK (status IN ('Successful', 'PartiallySuccessful', 'Failed')),
  CONSTRAINT ingestion_batch_triggered_by_check
    CHECK (triggered_by IN ('EventDriven', 'Admin')),
  CONSTRAINT ingestion_batch_records_processed_check CHECK (records_processed >= 0),
  CONSTRAINT ingestion_batch_records_accepted_check  CHECK (records_accepted >= 0),
  CONSTRAINT ingestion_batch_records_rejected_check  CHECK (records_rejected >= 0),
  CONSTRAINT ingestion_batch_record_counts_check
    CHECK (records_accepted + records_rejected = records_processed),
  CONSTRAINT ingestion_batch_time_order_check CHECK (end_time >= start_time),
  CONSTRAINT ingestion_batch_checksum_check
    CHECK (checksum IS NULL OR checksum ~ '^[0-9a-f]{64}$')
);

-- Skip a file whose checksum matches an earlier Successful/PartiallySuccessful batch.
CREATE INDEX ingestion_batch_checksum_idx ON transactions.ingestion_batch (checksum);

-- GET /api/admin/ingestion-batches: newest first.
CREATE INDEX ingestion_batch_start_time_idx ON transactions.ingestion_batch (start_time DESC);
