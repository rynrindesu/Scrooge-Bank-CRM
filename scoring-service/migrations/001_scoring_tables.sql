-- scoring-service: churn scoring runs and client risk scores (Feature 4, IDT-74)
--
-- Runs as scoring_svc, whose search_path is the scoring schema. The schema, the
-- user and audit_log come from infrastructure/sql/setup-schemas.sql.
--
-- A run (nightly schedule or Admin recalculation) is split into pages of 100
-- clients, scored in parallel by the crm-scoring Lambda. Each page writes one
-- client_risk_score row per client, plus its audit rows, in one transaction.
-- Every run adds a new row per client; the latest row is the client's current score.
-- client_id and assigned_agent_id are plain uuids with no foreign key: clients and
-- users live in other services' schemas (STD-DB-05).

CREATE TABLE scoring_run (
  run_id             uuid PRIMARY KEY,
  -- UTC date the run started. Each churn task's idempotency key uses it, so a page
  -- retried after midnight still uses the same key.
  run_date           date NOT NULL,
  -- Signals and "days since last transaction" are measured up to this instant.
  as_of              timestamptz NOT NULL,
  triggered_by       text NOT NULL CHECK (triggered_by IN ('Scheduled', 'Admin')),
  -- The Admin's userId for an Admin recalculation; NULL for the schedule.
  requested_by       uuid,
  -- Set for a single-client recalculation.
  client_id          uuid,
  total_clients      integer NOT NULL CHECK (total_clients >= 0),
  total_pages        integer NOT NULL CHECK (total_pages >= 0),
  pages_done         integer NOT NULL DEFAULT 0 CHECK (pages_done >= 0),
  clients_processed  integer NOT NULL DEFAULT 0 CHECK (clients_processed >= 0),
  risk_level_changes integer NOT NULL DEFAULT 0 CHECK (risk_level_changes >= 0),
  status             text NOT NULL DEFAULT 'Running' CHECK (status IN ('Running', 'Completed')),
  started_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT scoring_run_admin_has_requester
    CHECK (triggered_by <> 'Admin' OR requested_by IS NOT NULL),
  CONSTRAINT scoring_run_completed_has_end
    CHECK ((status = 'Completed') = (finished_at IS NOT NULL))
);

-- One row per finished page, so a page retried by SQS is never counted twice.
CREATE TABLE scoring_run_page (
  page_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       uuid NOT NULL REFERENCES scoring_run (run_id),
  page         integer NOT NULL CHECK (page >= 1),
  client_ids   uuid[] NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scoring_run_page_once UNIQUE (run_id, page)
);

CREATE TABLE client_risk_score (
  score_id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id              uuid NOT NULL,
  run_id                 uuid NOT NULL REFERENCES scoring_run (run_id),
  -- From client-service at scoring time, for the agent's at-risk list.
  assigned_agent_id      uuid NOT NULL,
  -- The model's probability, 0 to 1. NULL when Unscored.
  risk_score             numeric(5,4) CHECK (risk_score BETWEEN 0 AND 1),
  risk_level             text NOT NULL CHECK (risk_level IN ('Low', 'Med', 'High', 'Unscored')),
  -- The client's level in its previous score; NULL the first time it is scored.
  previous_risk_level    text CHECK (previous_risk_level IN ('Low', 'Med', 'High', 'Unscored')),
  -- Active accounts pooled into this score; 0 means Unscored.
  based_on_account_count integer NOT NULL CHECK (based_on_account_count >= 0),
  -- The model's top factors: [{ "feature", "label", "contribution" }].
  top_factors            jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Plain-language reasons and suggested actions, High only.
  reasons                jsonb,
  suggested_actions      jsonb,
  model_version          text NOT NULL,
  calculated_at          timestamptz NOT NULL DEFAULT now(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),

  -- One score per client per run, so a retried page never duplicates it.
  CONSTRAINT client_risk_score_once_per_run UNIQUE (client_id, run_id),
  CONSTRAINT client_risk_score_unscored_has_no_score
    CHECK ((risk_level = 'Unscored') = (risk_score IS NULL)),
  CONSTRAINT client_risk_score_unscored_has_no_accounts
    CHECK ((risk_level = 'Unscored') = (based_on_account_count = 0)),
  CONSTRAINT client_risk_score_reasons_high_only
    CHECK (risk_level = 'High' OR (reasons IS NULL AND suggested_actions IS NULL))
);

-- A client's current score (the latest row), and its previous level for change detection.
CREATE INDEX client_risk_score_client_latest ON client_risk_score (client_id, calculated_at DESC);
-- At-risk lists: by agent, and across all agents (Admin rollup).
CREATE INDEX client_risk_score_agent_level ON client_risk_score (assigned_agent_id, risk_level);
CREATE INDEX client_risk_score_run ON client_risk_score (run_id);
