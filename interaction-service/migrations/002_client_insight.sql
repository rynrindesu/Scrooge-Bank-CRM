SET search_path TO interactions, public;

CREATE TABLE client_insight (
  insight_id    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id     uuid        NOT NULL,
  summary       text        NOT NULL,
  generated_at  timestamptz NOT NULL DEFAULT now(),
  model_version text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX client_insight_client_generated_idx
  ON client_insight (client_id, generated_at DESC);
