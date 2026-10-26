'use strict';
/**
 * The currency of accounts, for showing next to amounts in the Admin transaction list.
 *
 * A transaction has no currency of its own: it is the currency of its account, and accounts belong to
 * client-service. This asks client-service for one page's accounts in a single call (POST /api/accounts/lookup,
 * at most 100 IDs per call), with this service's own token through callService. Nothing is stored here.
 *
 * It never fails a request. If client-service is not configured, is down, or answers in a way that is not understood,
 * the result is empty and the list is shown without currencies. Only counts and fixed text are logged, never IDs.
 */
const { callService, logger } = require('@crm/shared');

const MAX_PER_CALL = 100;
const CURRENCY = /^[A-Z]{3}$/;

/**
 * @param {{ call?: Function, baseUrl?: string }} [options]  `call` and `baseUrl` are for tests
 */
function createAccountCurrency({ call = callService, baseUrl = process.env.CLIENT_SERVICE_URL } = {}) {
  /**
   * @param {string[]} accountIds
   * @returns {Promise<Map<string, string>>}  lower-case account ID -> currency; accounts that are unknown are absent
   */
  async function lookup(accountIds) {
    const currencies = new Map();
    const wanted = [...new Set(accountIds.map((id) => String(id).toLowerCase()))];
    if (wanted.length === 0) return currencies;
    if (!baseUrl) {
      logger.warn('Account currencies unavailable', { reason: 'CLIENT_SERVICE_URL is not set' });
      return currencies;
    }
    const url = `${baseUrl.replace(/\/+$/, '')}/api/accounts/lookup`;
    for (let start = 0; start < wanted.length; start += MAX_PER_CALL) {
      const group = wanted.slice(start, start + MAX_PER_CALL);
      try {
        const { data } = await call(url, { method: 'POST', body: { accountIds: group }, timeoutMs: 3000 });
        if (!data || !Array.isArray(data.accounts)) throw new Error('unexpected answer');
        for (const account of data.accounts) {
          if (account && typeof account.accountId === 'string' && CURRENCY.test(account.currency)) {
            currencies.set(account.accountId.toLowerCase(), account.currency);
          }
        }
      } catch (err) {
        logger.warn('Account currencies unavailable', { reason: 'lookup failed', errorName: err && err.name, errorCode: err && err.code });
        return new Map(); // all or nothing: a list with only some currencies would mislead
      }
    }
    return currencies;
  }

  return { lookup };
}

module.exports = { createAccountCurrency };
