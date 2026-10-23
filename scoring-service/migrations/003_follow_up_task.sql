-- scoring-service: the follow-up task for a High-risk score (Feature 4, IDT-77)
--
-- After a High score commits, the scoring Lambda asks interaction-service
-- (POST /api/tasks) for a System task for the assigned agent. interaction-service
-- either creates one (created = true) or, under its cooldown, returns the client's
-- existing task (created = false). Either way the taskId is recorded here, so a
-- page retried by SQS does not ask again. task_id is a plain uuid with no foreign
-- key: tasks live in the interactions schema (STD-DB-05).
--
-- Runs as scoring_svc, whose search_path is the scoring schema.

ALTER TABLE client_risk_score
  ADD COLUMN task_id      uuid,
  ADD COLUMN task_created boolean;

ALTER TABLE client_risk_score
  ADD CONSTRAINT client_risk_score_task_high_only
    CHECK (task_id IS NULL OR risk_level = 'High'),
  ADD CONSTRAINT client_risk_score_task_complete
    CHECK ((task_id IS NULL) = (task_created IS NULL));
