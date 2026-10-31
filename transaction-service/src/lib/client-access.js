'use strict';
/**
 * Decides whether a user may see a client's data: an Admin, or the Agent the client is assigned to.
 * An Admin is allowed for any client without asking client-service, on purpose. So an Admin asking for a
 * client that does not exist gets an empty page (and a Read audit entry for that ID), where an Agent gets
 * 403. Do not "fix" this by looking the client up for Admins.
 * The answer comes from client-service (GET /api/clients/{clientId}, which returns assignedAgentId),
 * called with this service's own token through callService.
 *
 * It fails closed. With CLIENT_SERVICE_URL unset, or when client-service refuses the call or does
 * not know the client, nobody is allowed. A client-service outage is passed on as
 * DEPENDENCY_UNAVAILABLE, so an Agent is not told "forbidden" for a problem that is not theirs.
 *
 * Until client-service lists GET /api/clients/:clientId in its serviceRoutes, its answer to this
 * service's token is a refusal, so Agents are denied. Nothing here needs to change when it does:
 * set CLIENT_SERVICE_URL and the check starts to work.
 */
const { callService } = require('@crm/shared');

const DENY_CODES = new Set(['FORBIDDEN', 'NOT_FOUND', 'UNAUTHENTICATED']);

/**
 * @param {{ call?: Function, baseUrl?: string }} [options]  `call` and `baseUrl` are for tests
 */
function createClientAccess({ call = callService, baseUrl = process.env.CLIENT_SERVICE_URL } = {}) {
  /**
   * @param {{ userId: string, role?: string }} agent  req.user
   * @param {string} clientId
   * @returns {Promise<boolean>}
   */
  async function canViewClient(agent, clientId) {
    if (agent && agent.role === 'Admin') return true;
    if (!baseUrl || !agent || !agent.userId) return false;
    const url = `${baseUrl.replace(/\/+$/, '')}/api/clients/${encodeURIComponent(clientId)}`;
    try {
      const { data } = await call(url, { timeoutMs: 3000, retries: 1 });
      return Boolean(data) && typeof data.assignedAgentId === 'string' && data.assignedAgentId === agent.userId;
    } catch (err) {
      if (err && DENY_CODES.has(err.code)) return false;
      throw err;
    }
  }

  return { canViewClient };
}

module.exports = { createClientAccess };
