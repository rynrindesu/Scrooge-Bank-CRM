'use strict';
/**
 * POST /api/transactions/account-summaries   internal, for service tokens only (client-service)
 *
 * client-service works out an account's balance as initialDeposit + netFlow. It never stores the
 * balance, so it asks here for the part that comes from transactions: for each account, the net
 * flow of Completed transactions, how many are Pending, and the date of the latest one.
 *
 * One grouped query over the requested accounts, never raw transactions. Money is summed in SQL
 * numeric and passed on as a decimal string. An account with no transactions has no row, and
 * client-service treats that as netFlow 0.00.
 *
 * Only totals leave this service, no client personal data, so nothing is written to the audit log.
 *
 * "asOf" is the end of the Singapore day of the newest transaction file that was ingested
 * successfully, read from the file name (transactions_YYYYMMDD.csv) in the batch's source_file.
 * Both queries run in one snapshot, so asOf always matches the totals next to it.
 */
const { parseAccountIds, summaryItem, asOfFromFileDay } = require('../lib/account-summary');

const SUMMARY_SQL = `
  SELECT account_id,
         COALESCE(SUM(CASE WHEN status = 'Completed' AND transaction_type = 'Deposit' THEN amount
                           WHEN status = 'Completed' AND transaction_type = 'Withdrawal' THEN -amount
                           ELSE 0 END), 0)::numeric(15,2) AS net_flow,
         count(*) FILTER (WHERE status = 'Pending')::integer AS pending_count,
         max(date) AS last_transaction_date
  FROM transaction
  WHERE account_id = ANY($1::uuid[])
  GROUP BY account_id
  ORDER BY account_id`;

// YYYYMMDD is fixed width, so the biggest string is the latest day.
const LATEST_FILE_DAY_SQL = `
  SELECT max(substring(source_file from 'transactions_([0-9]{8})[.]csv$')) AS file_day
  FROM ingestion_batch
  WHERE status IN ('Successful', 'PartiallySuccessful') AND source_file IS NOT NULL`;

/** @param {{ db: { withTransaction: Function } }} deps */
function createAccountSummaryRoutes({ db }) {
  async function summarise(req, res) {
    const accountIds = parseAccountIds(req.body);

    const { rows, fileDay } = await db.withTransaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const summaries = await tx.query(SUMMARY_SQL, [accountIds]);
      const latest = await tx.query(LATEST_FILE_DAY_SQL);
      return { rows: summaries.rows, fileDay: latest.rows[0] ? latest.rows[0].file_day : null };
    });

    res.json({ items: rows.map(summaryItem), asOf: asOfFromFileDay(fileDay) });
  }

  return { summarise };
}

module.exports = { createAccountSummaryRoutes, SUMMARY_SQL, LATEST_FILE_DAY_SQL };
