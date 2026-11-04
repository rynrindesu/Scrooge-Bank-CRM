import { authenticatedGet, authenticatedPost } from './users.js';

// Deployed services share one API address; local scoring runs on port 3004.
const base = (import.meta.env?.VITE_SCORING_API_URL
    || import.meta.env?.VITE_API_URL || 'http://localhost:3004').replace(/\/+$/, '');

export function mapScore(score) {
    if (!score?.clientId || !['Low', 'Med', 'High', 'Unscored'].includes(score.riskLevel)
        || !Number.isFinite(Date.parse(score.calculatedAt))) {
        throw new Error('The scoring service returned an invalid score.');
    }
    return {
        ...score,
        reasons: Array.isArray(score.reasons) ? score.reasons : [],
        suggestedActions: Array.isArray(score.suggestedActions) ? score.suggestedActions : [],
    };
}

export function createScoringApi(get = authenticatedGet, post = authenticatedPost, baseUrl = base) {
    async function list(path, { page = 1, pageSize = 100, signal } = {}) {
        const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        const result = await get(baseUrl, `${path}?${query}`, { signal });
        return { ...result, items: result.items.map(mapScore) };
    }
    async function queue(path, { signal } = {}) {
        // The scoring API accepts an empty body and does not deduplicate triggers.
        // The key satisfies the shared helper; failed POSTs are never retried automatically.
        const result = await post(baseUrl, path, {}, crypto.randomUUID(), { signal });
        if (result?.status !== 'queued') throw new Error('Recalculation could not be confirmed. Refresh scores before retrying.');
        return result;
    }
    return {
        listAdminScores: (options = {}) => list('/api/admin/churn-scores', options),
        listAgentScores: (agentId, options = {}) => list(`/api/agents/${encodeURIComponent(agentId)}/churn-scores`, options),
        async getClientScore(clientId, { signal } = {}) {
            return mapScore(await get(baseUrl, `/api/clients/${encodeURIComponent(clientId)}/churn-score`, { signal }));
        },
        recalculateAll: (options = {}) => queue('/api/scoring/recalculate', options),
        recalculateClient: (clientId, options = {}) => queue(`/api/clients/${encodeURIComponent(clientId)}/churn-score/recalculate`, options),
        // One risk level, highest first: an Agent's own clients (agentId), or every client for an Admin (null).
        // For the Dashboard watchlist and the Clients list's risk filter.
        /** @param {string | null} agentId @param {string} riskLevel @param {{ page?: number, pageSize?: number, signal?: AbortSignal }} [options] */
        async listAtLevel(agentId, riskLevel, { page = 1, pageSize = 100, signal } = {}) {
            const query = new URLSearchParams({ riskLevel, page: String(page), pageSize: String(pageSize) });
            const path = agentId ? `/api/agents/${encodeURIComponent(agentId)}/churn-scores` : '/api/admin/churn-scores';
            const result = await get(baseUrl, `${path}?${query}`, { signal });
            return { ...result, items: result.items.map(mapScore) };
        },
        // IDT-80: what the Agent did when completing a churn follow-up task. `key` is the Idempotency-Key,
        // reused when the same completion is retried (scoring-service also returns a repeat as 200).
        recordAction(input, key, { signal } = {}) {
            return post(baseUrl, '/api/scoring/actions', input, key, { signal });
        },
        listClientActions(clientId, { signal } = {}) {
            return get(baseUrl, `/api/scoring/clients/${encodeURIComponent(clientId)}/actions`, { signal });
        },
        // IDT-81: the clients flagged High now, with their task and the actions taken since (Admins: all or
        // one Agent; Agents: their own).
        /** @param {{ agentId?: string, page?: number, pageSize?: number, signal?: AbortSignal }} [options] */
        listFlagged({ agentId, page = 1, pageSize = 100, signal } = {}) {
            const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
            if (agentId) query.set('agentId', agentId);
            return get(baseUrl, `/api/scoring/flagged?${query}`, { signal });
        },
    };
}

export const { listAdminScores, listAgentScores, getClientScore, recalculateAll, recalculateClient, listAtLevel, recordAction, listClientActions, listFlagged } = createScoringApi();
