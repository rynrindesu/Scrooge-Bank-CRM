'use strict';

const shared = require('@crm/shared');

/**
 * Whether userId is an Active Agent, asked of user-service with this service's token.
 * A user who does not exist, is disabled, is being disabled or is not an Agent returns false.
 * Throws DEPENDENCY_UNAVAILABLE when user-service cannot answer.
 */
async function isActiveAgent(userId, { callService = shared.callService } = {}) {
  const baseUrl = process.env.USER_SERVICE_URL;
  if (!baseUrl) {
    shared.logger.warn('Agent check unavailable', { reason: 'USER_SERVICE_URL is not set' });
    throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'The agent could not be checked. Try again later.');
  }
  let data;
  try {
    // An Admin is waiting, and reactivation holds the client's row lock during this call.
    ({ data } = await callService(`${baseUrl.replace(/\/+$/, '')}/api/users/${userId}`, {
      timeoutMs: 3000, retries: 1
    }));
  } catch (error) {
    if (error?.code === 'NOT_FOUND') return false;
    throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'The agent could not be checked. Try again later.');
  }
  return data?.role === 'Agent' && data.status === 'Active' && data.authSyncPending !== true;
}

module.exports = { isActiveAgent };
