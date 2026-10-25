import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScoringApi } from '../src/api/scoring.js';

const clientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const score = { clientId, riskLevel: 'High', riskScore: 0.86, calculatedAt: '2026-10-24T00:00:00Z', reasons: null, suggestedActions: null };

test('score lists use the role-specific endpoints, paging and cancellation without dashboard filters', async () => {
    const calls = [];
    const api = createScoringApi(async (...args) => {
        calls.push(args);
        return { items: [score], page: 2, pageSize: 100, totalItems: 101 };
    }, undefined, 'https://scoring.test');
    const signal = new AbortController().signal;
    const result = await api.listAdminScores({ page: 2, signal, riskLevel: 'High', agentFilter: 'ignored' });
    assert.deepEqual(calls[0], ['https://scoring.test', '/api/admin/churn-scores?page=2&pageSize=100', { signal }]);
    assert.deepEqual(result.items[0].reasons, []);
    assert.deepEqual(result.items[0].suggestedActions, []);
    assert.equal(result.items[0].reasoningGeneratedAt, undefined, 'do not invent a reasoning timestamp');
    await api.listAgentScores('a/b');
    assert.equal(calls[1][1], '/api/agents/a%2Fb/churn-scores?page=1&pageSize=100');
});

test('both triggers submit empty bodies, encoded UUID paths and the existing authenticated POST helper', async () => {
    const calls = [];
    const api = createScoringApi(undefined, async (...args) => { calls.push(args); return { status: 'queued' }; }, 'https://scoring.test');
    const signal = new AbortController().signal;
    await api.recalculateAll({ signal, riskLevel: 'High' });
    await api.recalculateClient('a/b', { signal });
    assert.equal(calls[0][1], '/api/scoring/recalculate');
    assert.equal(calls[1][1], '/api/clients/a%2Fb/churn-score/recalculate');
    for (const call of calls) {
        assert.deepEqual(call[2], {});
        assert.match(call[3], /^[\da-f-]{36}$/);
        assert.equal(call[4].signal, signal);
    }
});

test('an unconfirmed or failed trigger is sent once and never automatically retried', async () => {
    let calls = 0;
    const api = createScoringApi(undefined, async () => { calls += 1; return { status: 'complete' }; });
    await assert.rejects(api.recalculateAll(), /could not be confirmed/);
    assert.equal(calls, 1);
    const failure = Object.assign(new Error('unavailable'), { status: 503 });
    const broken = createScoringApi(undefined, async () => { calls += 1; throw failure; });
    await assert.rejects(broken.recalculateClient(clientId), error => error === failure);
    assert.equal(calls, 2);
});

test('single-score reads encode the path and reject invalid timestamps instead of claiming an update', async () => {
    const calls = [];
    const api = createScoringApi(async (...args) => { calls.push(args); return score; });
    const signal = new AbortController().signal;
    assert.equal((await api.getClientScore('a/b', { signal })).riskScore, 0.86);
    assert.equal(calls[0][1], '/api/clients/a%2Fb/churn-score');
    assert.equal(calls[0][2].signal, signal);
    await assert.rejects(createScoringApi(async () => ({ ...score, calculatedAt: 'invalid' })).getClientScore(clientId), /invalid score/);
});
