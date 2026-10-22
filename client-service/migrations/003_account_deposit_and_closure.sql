-- Apply once as clients_svc, inside a transaction, after 002_client_deactivation.sql.

-- Every account records its opening deposit (0.00 or more). The balance itself is
-- never stored: client-service computes initial_deposit + transaction net flow on read.
-- Accounts opened before this migration had no deposit field; they start at 0.00.
ALTER TABLE clients.account ADD COLUMN initial_deposit NUMERIC(15,2) NOT NULL DEFAULT 0.00;
ALTER TABLE clients.account ALTER COLUMN initial_deposit DROP DEFAULT;
ALTER TABLE clients.account ADD CONSTRAINT account_initial_deposit_check CHECK (
    initial_deposit >= 0);

-- Closure replaces deletion and requires a reason (Feature 2).
ALTER TABLE clients.account ADD COLUMN closure_reason TEXT;
ALTER TABLE clients.account ADD CONSTRAINT account_closure_reason_check CHECK (
    closure_reason IS NULL
    OR char_length(btrim(closure_reason)) BETWEEN 1 AND 500);
ALTER TABLE clients.account ADD CONSTRAINT account_closed_reason_required_check CHECK (
    status <> 'Closed' OR closure_reason IS NOT NULL);
