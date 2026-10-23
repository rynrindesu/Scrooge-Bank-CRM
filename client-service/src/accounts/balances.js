'use strict';

const shared = require('@crm/shared');

// Balances are never stored: balance = initialDeposit + netFlow, where netFlow
// (Completed deposits minus Completed withdrawals) comes from transaction-service.
// Money stays in integer cents (BigInt) so no value passes through floating point.

const MAX_ACCOUNTS_PER_CALL = 100;
const DECIMAL = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

function toCents(value) {
  const match = typeof value === 'string' && DECIMAL.exec(value);
  if (!match) throw new Error('Not a decimal amount');
  const [, sign, units, fraction = ''] = match;
  const cents = BigInt(units) * 100n + BigInt(fraction.padEnd(2, '0'));
  return sign ? -cents : cents;
}

function fromCents(cents) {
  const sign = cents < 0n ? '-' : '';
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

function addDecimals(a, b) {
  return fromCents(toCents(a) + toCents(b));
}

function unavailable(reason) {
  // Only counts and fixed text are logged; never account IDs with client data.
  shared.logger.warn('Account summaries unavailable', { reason });
  return new shared.AppError('DEPENDENCY_UNAVAILABLE', 'Account balances could not be checked. Try again later.');
}

/**
 * Per account: { balance, balanceAsOf, pendingCount }, keyed by accountId.
 * @param {{ accountId: string, initialDeposit: string }[]} accounts
 * Throws DEPENDENCY_UNAVAILABLE when transaction-service cannot answer correctly.
 */
async function getAccountBalances(accounts, { callService = shared.callService } = {}) {
  const balances = new Map();
  if (!accounts.length) return balances;
  const baseUrl = process.env.TRANSACTION_SERVICE_URL;
  if (!baseUrl) throw unavailable('TRANSACTION_SERVICE_URL is not set');

  for (let start = 0; start < accounts.length; start += MAX_ACCOUNTS_PER_CALL) {
    const batch = accounts.slice(start, start + MAX_ACCOUNTS_PER_CALL);
    const requested = new Set(batch.map(account => account.accountId));
    // An agent is waiting, and closing holds a row lock during this call.
    const { data } = await callService(`${baseUrl.replace(/\/+$/, '')}/api/transactions/account-summaries`, {
      method: 'POST', body: { accountIds: [...requested] }, timeoutMs: 3000, retries: 1
    });
    if (!data || !Array.isArray(data.items)) throw unavailable('malformed response');
    const balanceAsOf = typeof data.asOf === 'string' ? data.asOf : null;

    const summaries = new Map();
    for (const item of data.items) {
      if (!item || !requested.has(item.accountId)
        || !Number.isSafeInteger(item.pendingCount) || item.pendingCount < 0) {
        throw unavailable('malformed summary');
      }
      summaries.set(item.accountId, item);
    }
    for (const account of batch) {
      // No summary means no transactions yet: netFlow 0.00, nothing pending.
      const summary = summaries.get(account.accountId);
      let balance;
      try {
        balance = addDecimals(account.initialDeposit, summary ? summary.netFlow : '0.00');
      } catch {
        throw unavailable('malformed amount');
      }
      balances.set(account.accountId, {
        balance, balanceAsOf, pendingCount: summary ? summary.pendingCount : 0
      });
    }
  }
  return balances;
}

module.exports = { getAccountBalances, addDecimals, toCents, fromCents };
