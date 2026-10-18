-- Creates the transaction table to store validated bank transactions
-- imported from CSV files. Each transaction retains its source ID to
-- prevent duplicates and references its ingestion batch for traceability.
-- Indexes support efficient retrieval by client, account, date, and batch.

CREATE TABLE transactions.transaction (
  transaction_id   uuid          PRIMARY KEY,
  client_id        uuid          NOT NULL,
  account_id       uuid          NOT NULL,
  transaction_type text          NOT NULL,
  amount           numeric(15,2) NOT NULL,
  date             timestamptz   NOT NULL,
  status           text          NOT NULL,
  -- Every transaction comes from an ingested file, so it always belongs to the batch that saved it.
  batch_id         uuid          NOT NULL REFERENCES transactions.ingestion_batch (batch_id),
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT transaction_transaction_type_check
    CHECK (transaction_type IN ('Deposit', 'Withdrawal')),
  CONSTRAINT transaction_status_check
    CHECK (status IN ('Completed', 'Pending', 'Failed')),
  CONSTRAINT transaction_amount_check CHECK (amount > 0)
);

-- GET /api/clients/{clientId}/transactions
CREATE INDEX transaction_client_id_date_idx  ON transactions.transaction (client_id, date DESC);
-- GET /api/accounts/{accountId}/transactions, and the scoring Lambda's account join
CREATE INDEX transaction_account_id_date_idx ON transactions.transaction (account_id, date DESC);
-- GET /api/admin/transactions
CREATE INDEX transaction_date_idx            ON transactions.transaction (date DESC);
-- Trace or count the rows written by one ingestion run
CREATE INDEX transaction_batch_id_idx        ON transactions.transaction (batch_id);
