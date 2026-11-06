import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalRecord, goalProgress, updateGoalProgress, validateGoalInput } from '../src/goal-rules.js';

const input = { clientId: 'client-1', accountId: null, goalType: 'Retirement', goalName: 'Retirement fund', targetAmount: 100000, targetDate: '2035-12-31' };

test('goal creation defaults current amount to zero and status to Active', () => {
    assert.deepEqual(createGoalRecord(input, 'goal-1', '2026-10-15T00:00:00.000Z'), {
        ...input, id: 'goal-1', currentAmount: 0, status: 'Active', createdAt: '2026-10-15T00:00:00.000Z'
    });
});

test('goal creation preserves an agent-entered current amount', () => {
    const goal = createGoalRecord({ ...input, currentAmount: 1250.5 }, 'goal-2', '2026-10-15T00:00:00.000Z');
    assert.equal(goal.currentAmount, 1250.5);
    assert.equal(goal.status, 'Active');
});

test('goal progress is computed at query time and capped at 100 percent', () => {
    assert.equal(goalProgress({ currentAmount: 25000, targetAmount: 100000 }), 25);
    assert.equal(goalProgress({ currentAmount: 125000, targetAmount: 100000 }), 100);
    assert.equal(goalProgress({ currentAmount: 100, targetAmount: 0 }), 0);
});

test('goal progress updates preserve agent-reported amount and status', () => {
    const goal = createGoalRecord(input, 'goal-1', '2026-10-15T00:00:00.000Z');
    assert.deepEqual(updateGoalProgress(goal, { currentAmount: 25000 }), { ...goal, currentAmount: 25000 });
    assert.deepEqual(updateGoalProgress(goal, { status: 'Completed' }), { ...goal, status: 'Completed' });
});

test('goal validation rejects invalid amounts, types and dates', () => {
    assert.equal(validateGoalInput({ ...input, targetAmount: 0 }), 'Target amount must be greater than zero.');
    assert.equal(validateGoalInput({ ...input, goalType: 'Travel' }), 'Choose a valid goal type.');
    assert.equal(validateGoalInput({ ...input, targetDate: 'not-a-date' }), 'Target date must use YYYY-MM-DD format.');
    assert.throws(() => updateGoalProgress(createGoalRecord(input, 'goal-1', '2026-10-15T00:00:00.000Z'), { currentAmount: -1 }), /Current amount cannot be negative/);
});

test('goal amounts use the funding account currency, SGD when not linked', async () => {
    const { goalCurrency } = await import('../src/goal-rules.js');
    const accounts = [
        { accountId: 'a-usd', currency: 'USD', status: 'Active' },
        { accountId: 'a-eur', currency: 'EUR', status: 'Closed' },
    ];
    assert.equal(goalCurrency('a-usd', accounts), 'USD');
    assert.equal(goalCurrency('a-eur', accounts), 'EUR');
    assert.equal(goalCurrency('', accounts), 'SGD');
    assert.equal(goalCurrency(null, accounts), 'SGD');
    assert.equal(goalCurrency('unknown', accounts), 'SGD');
    assert.equal(goalCurrency('a-usd', []), 'SGD');
});
