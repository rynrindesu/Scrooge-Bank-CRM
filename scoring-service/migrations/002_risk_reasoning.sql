-- scoring-service: AI-generated reasoning on High-risk scores (Feature 4, IDT-76)
--
-- For a High client, Amazon Bedrock writes plain-language reasoning and suggested
-- actions (suggested_actions, from 001). To control cost, reasoning is reused for up
-- to REASONING_TTL_DAYS: a new score row then copies the earlier reasoning and keeps
-- its original reasoning_generated_at, with reasoning_reused = true.
--
-- Runs as scoring_svc, whose search_path is the scoring schema.

ALTER TABLE client_risk_score
  ADD COLUMN reasoning              text,
  ADD COLUMN reasoning_generated_at timestamptz,
  -- The selected reasons (the model's top factors, e.g. ["days_since_last_txn"]) the
  -- reasoning was based on. New reasoning is generated when today's reasons differ.
  ADD COLUMN reasoning_reasons      jsonb,
  -- The risk score when the reasoning was generated, for the REASONING_SCORE_DELTA check.
  ADD COLUMN reasoning_risk_score   numeric(5,4) CHECK (reasoning_risk_score BETWEEN 0 AND 1),
  -- The Bedrock model that wrote it.
  ADD COLUMN reasoning_model        text,
  -- true when copied from an earlier row; false when generated for this row.
  ADD COLUMN reasoning_reused       boolean;

ALTER TABLE client_risk_score
  ADD CONSTRAINT client_risk_score_reasoning_high_only
    CHECK (risk_level = 'High' OR (reasoning IS NULL AND reasoning_generated_at IS NULL
                                   AND reasoning_reasons IS NULL AND reasoning_reused IS NULL)),
  -- Reasoning always comes with when, from what and whether it was reused.
  ADD CONSTRAINT client_risk_score_reasoning_complete
    CHECK (reasoning IS NULL
           OR (reasoning_generated_at IS NOT NULL AND reasoning_reasons IS NOT NULL
               AND reasoning_risk_score IS NOT NULL AND reasoning_model IS NOT NULL
               AND reasoning_reused IS NOT NULL));
