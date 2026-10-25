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
    };
}

export const { listAdminScores, listAgentScores, getClientScore, recalculateAll, recalculateClient } = createScoringApi();
