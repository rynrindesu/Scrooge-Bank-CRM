SET search_path TO interactions, public;

INSERT INTO client_goal (goal_id, client_id, account_id, goal_type, goal_name, current_amount, target_amount, target_date, status, created_at, updated_at)
VALUES
  ('b0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000001', 'Property',   'Buy HDB Flat',                45000.00,  200000.00, '2030-12-31', 'Active', '2026-03-01T08:00:00Z', '2026-09-01T08:00:00Z'),
  ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', NULL,                                    'Retirement', 'Retirement Fund',             120000.00, 500000.00, '2040-05-15', 'Active', '2026-03-01T08:00:00Z', '2026-09-01T08:00:00Z'),
  ('b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002', NULL,                                    'Education',  'Children''s University Fund', 25000.00,  80000.00,  '2032-07-01', 'Active', '2026-04-01T08:00:00Z', '2026-09-01T08:00:00Z');

INSERT INTO interaction (interaction_id, client_id, agent_id, type, channel, goal_id, notes, outcome, complaint_status, created_at, updated_at)
VALUES
  ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Call',            'Phone',     NULL,                                    'Discussed property goal progress and reviewed savings plan.',         'Resolved',           NULL,            '2026-09-05T10:00:00Z', '2026-09-05T10:00:00Z'),
  ('e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Meeting',         'In-person', NULL,                                    'Annual review conducted. Action items identified, follow-up needed.', 'Follow-up Required',  NULL,            '2026-09-15T14:00:00Z', '2026-09-15T14:00:00Z'),
  ('e0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Complaint',       'Phone',     NULL,                                    'Client complained about a failed withdrawal transaction.',            'Escalated',          'Investigating', '2026-09-20T09:00:00Z', '2026-09-20T09:00:00Z'),
  ('e0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Goal Discussion', 'Chat',      'b0000000-0000-4000-8000-000000000001', 'Reviewed HDB savings progress. Client is on track for target date.',  'Resolved',           NULL,            '2026-10-01T11:00:00Z', '2026-10-01T11:00:00Z'),
  ('e0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Email',           'Email',     NULL,                                    'Client queried account balance. Clarified via email.',               'Resolved',           NULL,            '2026-10-02T08:00:00Z', '2026-10-02T08:00:00Z'),
  ('e0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Call',            'Phone',     NULL,                                    'Discussed retirement planning options. Will send materials.',         'Follow-up Required',  NULL,            '2026-10-05T15:00:00Z', '2026-10-05T15:00:00Z');

INSERT INTO task (task_id, interaction_id, client_id, assigned_agent_id, due_date, priority, status, source, notes, created_at, updated_at)
VALUES
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', '2026-09-17', 'High', 'In-progress', 'Agent', 'Follow up on annual review action items with Alice.', '2026-09-15T14:00:00Z', '2026-09-15T14:00:00Z'),
  ('f0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', '2026-10-07', 'Med',  'Open',        'Agent', 'Send retirement planning materials to Bob.',         '2026-10-05T15:00:00Z', '2026-10-05T15:00:00Z');

INSERT INTO client_insight (insight_id, client_id, summary, generated_at, model_version, created_at, updated_at)
VALUES
  ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Alice Ang is an active client with two financial goals and recent complaint history requiring follow-up.', now() - INTERVAL '1 hour', 'amazon.nova-pro-v1:0', now() - INTERVAL '1 hour', now() - INTERVAL '1 hour');
