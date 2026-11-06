import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScoringApi } from '../src/api/scoring.js';
import {
    riskTone, riskLabel, scoreText, basedOnText, formatSgt, noReasoningText, clientName, agentName, isChurnTask,
    suggestionsFromNotes, churnTaskSummary, CHURN_TASK_TITLE, matchedFrom, matchedLabel, actionSummary, taskState, coverage, clientsAtRisk,
} from '../src/churn-view.js';

const clientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const score = { clientId, riskLevel: 'High', riskScore: 0.86, calculatedAt: '2026-10-24T00:00:00Z', reasons: null, suggestedActions: null };

function fakes(result = { items: [score], page: 1, pageSize: 5, totalItems: 1 }) {
    const calls = [];
    const api = createScoringApi(
        async (...args) => { calls.push({ method: 'GET', args }); return result; },
        async (...args) => { calls.push({ method: 'POST', args }); return { actionId: 'x' }; },
        'https://scoring.test',
    );
    return { api, calls };
}

test('levels: tone and label', () => {
    assert.equal(riskTone('High'), 'danger');
    assert.equal(riskTone('Med'), 'amber');
    assert.equal(riskTone('Low'), 'signal');
    assert.equal(riskTone('Unscored'), 'neutral');
    assert.equal(riskLabel('Med'), 'Medium');
});

test('the 0-1 score shows as a whole number out of 100, never a percentage', () => {
    assert.equal(scoreText(0.8123), '81');
    assert.equal(scoreText(0), '0');
    assert.equal(scoreText(1), '100');
    assert.equal(scoreText(null), '—');
});

test('account wording, Singapore times and empty-reasoning text', () => {
    assert.equal(basedOnText(2), 'Based on 2 active accounts');
    assert.equal(basedOnText(1), 'Based on 1 active account');
    assert.equal(basedOnText(0), 'No active accounts');
    assert.equal(formatSgt('2026-10-23T19:00:00Z'), '24 Oct 2026, 03:00');
    assert.equal(formatSgt('2026-10-23T19:00:00Z', { time: false }), '24 Oct 2026');
    assert.equal(formatSgt(null), '—');
    assert.equal(noReasoningText(null), 'Awaiting first score.');
    assert.match(noReasoningText({ riskLevel: 'Unscored' }), /no active accounts/);
    assert.match(noReasoningText({ riskLevel: 'Low' }), /only generated for High/);
});

test('names fall back to IDs', () => {
    assert.equal(clientName({ fullName: 'Tan Wei Ming' }, 'x'), 'Tan Wei Ming');
    assert.equal(clientName(undefined, 'c1'), 'c1');
    assert.equal(agentName(new Map([['a1', 'Demo Agent']]), 'a1'), 'Demo Agent');
    assert.equal(agentName(new Map(), 'a2'), 'a2');
});

test('churn tasks are the System tasks, whatever the case', () => {
    assert.equal(isChurnTask({ source: 'System' }), true);
    assert.equal(isChurnTask({ source: 'system' }), true);
    assert.equal(isChurnTask({ source: 'Agent' }), false);
    assert.equal(isChurnTask(null), false);
});

test('a churn task shows a short title and description in lists, not its full notes', () => {
    const notes = 'Churn risk High (99/100).\nReasons: No recent transactions.\nReasoning: Activity stopped.\nSuggested actions:\n- Call the client';
    assert.equal(CHURN_TASK_TITLE, 'Churn Risk Task');
    assert.equal(churnTaskSummary(notes), 'Follow up on High churn risk (99/100)');
    assert.equal(churnTaskSummary('Something else'), 'Follow up on High churn risk');
    assert.equal(churnTaskSummary(null), 'Follow up on High churn risk');
});

test('a churn task\'s own suggestions are read from the notes the scoring Lambda writes', () => {
    const notes = 'Churn risk High (86/100).\nReasons: No recent transactions.\nReasoning: Activity stopped.\nSuggested actions:\n- Call the client\n- Review their savings options';
    assert.deepEqual(suggestionsFromNotes(notes), ['Call the client', 'Review their savings options']);
    assert.deepEqual(suggestionsFromNotes('Churn risk High (86/100).\nAI reasoning is not available for this score.'), []);
    assert.deepEqual(suggestionsFromNotes(null), []);
});

test('matched rule mirrors scoring-service, with labels', () => {
    const s = ['a', 'b'];
    assert.equal(matchedFrom(s, ['a', 'b'], false), 'Yes');
    assert.equal(matchedFrom(s, ['a'], false), 'Partly');
    assert.equal(matchedFrom(s, [], true), 'No');
    assert.equal(matchedFrom(s, [], false), null);
    assert.equal(matchedLabel('Yes'), 'Followed the suggestion');
    assert.equal(matchedLabel(null), '');
    assert.equal(actionSummary({ interactionType: 'Account Servicing', channel: 'Phone', outcome: 'Resolved' }), 'Account Servicing · Phone · Resolved');
});

test('task state and the Admin coverage strip', () => {
    assert.deepEqual(taskState(null, undefined), { label: 'No task yet', tone: 'neutral' });
    assert.deepEqual(taskState('t1', 'Open'), { label: 'Task open', tone: 'amber' });
    assert.deepEqual(taskState('t1', 'In-progress'), { label: 'Task in-progress', tone: 'cyan' });
    assert.deepEqual(taskState('t1', 'Done'), { label: 'Task done', tone: 'signal' });
    assert.equal(taskState('t1', undefined).label, 'Task status unavailable');
    const flagged = {
        items: [{ taskId: 't1' }, { taskId: 't2' }, { taskId: 't3' }, { taskId: null }],
        summary: { flagged: 4, withTask: 3, actioned: 1, awaitingAction: 3 },
    };
    const statuses = new Map([['t1', 'Open'], ['t2', 'Done'], ['t3', 'In-progress']]);
    assert.deepEqual(coverage(flagged, statuses), { flagged: 4, open: 1, inProgress: 1, done: 1, noTask: 1, awaitingAction: 3 });
});

test('listAtLevel asks for one risk level: an Agent\'s own list, or every client for an Admin', async () => {
    const { api, calls } = fakes();
    const signal = new AbortController().signal;
    const result = await api.listAtLevel('a1', 'High', { pageSize: 5, signal });
    assert.equal(calls[0].args[1], '/api/agents/a1/churn-scores?riskLevel=High&page=1&pageSize=5');
    assert.equal(calls[0].args[2].signal, signal);
    assert.deepEqual(result.items[0].reasons, [], 'null reasons become an empty list');
    await api.listAtLevel(null, 'Med');
    assert.equal(calls[1].args[1], '/api/admin/churn-scores?riskLevel=Med&page=1&pageSize=100');
});

test('recordAction posts the completion with its Idempotency-Key; history and flagged use their routes', async () => {
    const { api, calls } = fakes({ items: [], summary: {} });
    await api.recordAction({ taskId: 't1' }, 'key-1');
    assert.deepEqual(calls[0].args.slice(1, 4), ['/api/scoring/actions', { taskId: 't1' }, 'key-1']);
    await api.listClientActions('c 1');
    assert.equal(calls[1].args[1], '/api/scoring/clients/c%201/actions');
    await api.listFlagged({ agentId: 'a1' });
    await api.listFlagged();
    assert.equal(calls[2].args[1], '/api/scoring/flagged?page=1&pageSize=100&agentId=a1');
    assert.equal(calls[3].args[1], '/api/scoring/flagged?page=1&pageSize=100');
});

test('clientsAtRisk keeps one level from every page, highest score first', () => {
    const clients = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ clientId: id }));
    const risks = new Map([
        ['a', { riskLevel: 'High', riskScore: 0.71 }],
        ['b', { riskLevel: 'Low', riskScore: 0.1 }],
        ['c', { riskLevel: 'High', riskScore: 0.93 }],
        ['d', { riskLevel: 'Unscored', riskScore: null }],
    ]);
    assert.deepEqual(clientsAtRisk(clients, risks, 'High').map((c) => c.clientId), ['c', 'a']);
    assert.deepEqual(clientsAtRisk(clients, risks, 'Unscored').map((c) => c.clientId), ['d']);
    assert.deepEqual(clientsAtRisk(clients, risks, 'none').map((c) => c.clientId), ['e']);
    assert.deepEqual(clientsAtRisk(clients, null, 'High'), []);
});

test('P11-02: the two no-score states have distinct labels', () => {
    assert.equal(riskLabel('Unscored'), 'No activity');
    assert.equal(noReasoningText({ riskLevel: 'Unscored' }).startsWith('No activity: no active accounts'), true);
});
