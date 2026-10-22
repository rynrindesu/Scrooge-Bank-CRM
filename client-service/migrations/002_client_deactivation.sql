-- Apply once as clients_svc, inside a transaction, after 001_clients.sql.

-- Deactivation keeps the client for records and requires a reason (Feature 2).
ALTER TABLE clients.client ADD COLUMN deactivation_reason TEXT;

ALTER TABLE clients.client ADD CONSTRAINT client_deactivation_reason_check CHECK (
    deactivation_reason IS NULL
    OR char_length(btrim(deactivation_reason)) BETWEEN 1 AND 500);

ALTER TABLE clients.client ADD CONSTRAINT client_deactivated_reason_required_check CHECK (
    status <> 'Deactivated' OR deactivation_reason IS NOT NULL);
