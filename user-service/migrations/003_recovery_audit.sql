-- Durable source deduplication, separate from best-effort CloudTrail observations.
CREATE TABLE recovery_audit_event (
  event_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON recovery_audit_event FROM PUBLIC, users_svc;
GRANT SELECT, INSERT ON recovery_audit_event TO users_svc;
