'use strict';
/**
 * Asks client-service about one client (GET /api/clients/{clientId}, this service's token), so the
 * churn-score routes never read another schema:
 *   - an Agent may only see the score of a client assigned to them now (not when it was scored)
 *   - a single-client recalculation needs the client to exist and be Active
 *
 * Returns { assignedAgentId, status }, or null when client-service does not know the client.
 * Fails closed: CLIENT_SERVICE_URL unset or client-service unreachable is DEPENDENCY_UNAVAILABLE.
 */
const { AppError, callService, logger } = require('@crm/shared');

function createClientLookup({ call = callService, baseUrl = process.env.CLIENT_SERVICE_URL } = {}) {
  return async function findClient(clientId) {
    if (!baseUrl) {
      logger.warn('Client lookup unavailable', { reason: 'CLIENT_SERVICE_URL is not set' });
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'The client could not be checked. Try again later.');
    }
    try {
      // An Agent or Admin is waiting.
      const { data } = await call(`${baseUrl.replace(/\/+$/, '')}/api/clients/${encodeURIComponent(clientId)}`, {
        timeoutMs: 3000,
        retries: 1,
      });
      return { assignedAgentId: data && data.assignedAgentId, status: data && data.status };
    } catch (err) {
      if (err && err.code === 'NOT_FOUND') return null;
      logger.warn('Client lookup failed', { errorCode: err && err.code });
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'The client could not be checked. Try again later.');
    }
  };
}

module.exports = { createClientLookup };
