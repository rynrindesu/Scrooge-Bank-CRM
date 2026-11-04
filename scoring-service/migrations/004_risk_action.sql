-- scoring-service: what an Agent did about a High churn risk (Feature 4, IDT-80 and IDT-81)
--
-- When an Agent completes a churn follow-up task (the System task from IDT-77), they log the
-- interaction they had with the client (interaction-service) and may say which of the score's
-- suggested actions they took. One row per completed task records that here, so the Churn Risk
-- page can show "Actions Taken" next to the suggested actions, and Admins can see which flagged
-- clients have been acted on.
--
-- score_id is the score the task was created for; suggested_actions, risk_level and risk_score
-- are copied from it, so the record still says what was suggested after newer runs.
-- task_id and interaction_id are plain uuids with no foreign key: they live in the interactions
-- schema (STD-DB-05).
--
-- Runs as scoring_svc, whose search_path is the scoring schema.

CREATE TABLE risk_action (
  action_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id          uuid NOT NULL,
  score_id           uuid NOT NULL REFERENCES client_risk_score (score_id),
  task_id            uuid NOT NULL,
  interaction_id     uuid NOT NULL,
  agent_id           uuid NOT NULL,
  interaction_type   text NOT NULL,
  channel            text NOT NULL,
  outcome            text NOT NULL,
  -- The start of the interaction notes, for the Actions Taken column (the full notes stay in
  -- interaction-service).
  notes_excerpt      text,
  suggested_actions  jsonb NOT NULL DEFAULT '[]'::jsonb,
  matched_actions    jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The Agent ticked "something else".
  other_action       boolean NOT NULL DEFAULT false,
  -- Every suggestion taken: Yes; some: Partly; only something else: No; nothing said: NULL.
  matched            text CHECK (matched IN ('Yes', 'Partly', 'No')),
  risk_level         text NOT NULL CHECK (risk_level IN ('Low', 'Med', 'High', 'Unscored')),
  risk_score         numeric(5,4) CHECK (risk_score BETWEEN 0 AND 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  -- A task is completed once, and an interaction belongs to one task.
  CONSTRAINT risk_action_once_per_task UNIQUE (task_id),
  CONSTRAINT risk_action_once_per_interaction UNIQUE (interaction_id)
);

-- Actions Taken for a client, newest first.
CREATE INDEX risk_action_client_time ON risk_action (client_id, created_at DESC);
