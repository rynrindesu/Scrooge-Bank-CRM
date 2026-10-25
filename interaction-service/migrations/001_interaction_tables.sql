SET search_path TO interactions, public;

CREATE TABLE interaction (
  interaction_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('Call', 'Meeting', 'Email', 'Complaint', 'Goal Discussion')),
  channel text NOT NULL CHECK (channel IN ('Phone', 'Email', 'In-person', 'Chat')),
  goal_id uuid,
  notes text NOT NULL DEFAULT '',
  outcome text NOT NULL CHECK (outcome IN ('Resolved', 'Follow-up Required', 'Escalated')),
  complaint_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interaction_complaint_status_check CHECK (
    (type = 'Complaint' AND complaint_status IN ('Open', 'Investigating', 'Resolved', 'Closed'))
    OR (type <> 'Complaint' AND complaint_status IS NULL)
  )
);

CREATE TABLE client_goal (
  goal_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL,
  account_id uuid,
  goal_type text NOT NULL CHECK (goal_type IN ('Property', 'Retirement', 'Education', 'Other')),
  goal_name text NOT NULL CHECK (length(btrim(goal_name)) > 0),
  current_amount numeric(15,2) NOT NULL DEFAULT 0 CHECK (current_amount >= 0),
  target_amount numeric(15,2) NOT NULL CHECK (target_amount > 0),
  target_date date NOT NULL,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Completed', 'Cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE task (
  task_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  interaction_id uuid REFERENCES interaction(interaction_id),
  client_id uuid NOT NULL,
  assigned_agent_id uuid NOT NULL,
  due_date date NOT NULL,
  priority text NOT NULL CHECK (priority IN ('Low', 'Med', 'High')),
  status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In-progress', 'Done')),
  source text NOT NULL CHECK (source IN ('Agent', 'System')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_key (
  key_value text PRIMARY KEY,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  response_status integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX interaction_client_created_idx ON interaction (client_id, created_at DESC);
CREATE INDEX interaction_complaint_status_idx ON interaction (complaint_status) WHERE type = 'Complaint';
CREATE INDEX client_goal_client_idx ON client_goal (client_id, created_at DESC);
CREATE INDEX task_agent_status_idx ON task (assigned_agent_id, status, due_date);
CREATE INDEX task_client_idx ON task (client_id, created_at DESC);
