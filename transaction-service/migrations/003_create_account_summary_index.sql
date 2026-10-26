-- Speeds up POST /api/transactions/account-summaries, which totals Completed amounts and counts
-- Pending rows per account. The columns after INCLUDE are only stored in the index, so the grouped
-- query can be answered from the index alone.

CREATE INDEX transaction_account_summary_idx
  ON transactions.transaction (account_id)
  INCLUDE (status, transaction_type, amount, date);
