SET search_path TO interactions, public;

ALTER TABLE client_insight
  ADD COLUMN status text NOT NULL DEFAULT 'Ready'
    CHECK (status IN ('Queued', 'Ready', 'Failed')),
  ADD COLUMN failure_reason text,
  ALTER COLUMN summary DROP NOT NULL,
  ALTER COLUMN model_version DROP NOT NULL,
  ADD CONSTRAINT client_insight_ready_has_summary
    CHECK (status <> 'Ready' OR summary IS NOT NULL);

CREATE UNIQUE INDEX client_insight_one_queued_idx
  ON client_insight (client_id) WHERE status = 'Queued';
