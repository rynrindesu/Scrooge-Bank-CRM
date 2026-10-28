import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBalanceTrend } from '../src/api/balance-trend.js';

const day = (date, deposits = '0.00', withdrawals = '0.00') => ({ date, deposits, withdrawals });

test('the past is rebuilt backwards from the current balance, one end-of-day balance per day', () => {
    const trend = buildBalanceTrend({
        balance: '100.00',
        daily: [day('2026-10-23', '10.00'), day('2026-10-24'), day('2026-10-25', '0.00', '5.00')]
    });
    // Today ends at 100.00. Before today's 5.00 withdrawal it was 105.00, and the 10.00 deposit came before that.
    assert.deepEqual(trend.points, [
        { date: '2026-10-23', balance: '105.00' },
        { date: '2026-10-24', balance: '105.00' },
        { date: '2026-10-25', balance: '100.00' }
    ]);
    assert.equal(trend.change, '5.00', 'the net flow over the days shown: +10.00 and -5.00');
});

test('the last point is always the current balance, and the change is the net flow of the whole window', () => {
    const trend = buildBalanceTrend({
        balance: '84210.55',
        daily: [day('2026-10-24', '8600.00'), day('2026-10-25', '0.00', '1250.00')]
    });
    assert.equal(trend.points.at(-1).balance, '84210.55');
    assert.equal(trend.change, '7350.00');
});

test('a quiet window is a flat line with no change', () => {
    const trend = buildBalanceTrend({ balance: '84210.55', daily: [day('2026-10-24'), day('2026-10-25')] });
    assert.deepEqual(trend.points.map(point => point.balance), ['84210.55', '84210.55']);
    assert.equal(trend.change, '0.00');
});

test('money is added in whole cents, with no floating point error', () => {
    const trend = buildBalanceTrend({ balance: '0.30', daily: [day('2026-10-24', '0.10'), day('2026-10-25', '0.20')] });
    assert.deepEqual(trend.points.map(point => point.balance), ['0.10', '0.30']);
    assert.equal(trend.change, '0.30');
    const large = buildBalanceTrend({ balance: '9007199254740993.01', daily: [day('2026-10-25', '0.01')] });
    assert.equal(large.points[0].balance, '9007199254740993.01', 'beyond what a JS number can hold exactly');
});

test('a balance that was lower before a withdrawal can go negative in the past, and keeps its sign', () => {
    const trend = buildBalanceTrend({ balance: '10.00', daily: [day('2026-10-24', '50.00'), day('2026-10-25', '0.00', '20.00')] });
    assert.deepEqual(trend.points.map(point => point.balance), ['30.00', '10.00']);
    const negative = buildBalanceTrend({ balance: '-5.50', daily: [day('2026-10-25')] });
    assert.equal(negative.points[0].balance, '-5.50');
    assert.equal(buildBalanceTrend({ balance: '0.00', daily: [day('2026-10-25', '0.00', '0.00')] }).change, '0.00', 'no "-0.00"');
});

test('days before the account was opened are left out, and the change counts only the days shown', () => {
    const daily = [day('2026-10-23', '999.00'), day('2026-10-24', '100.00'), day('2026-10-25', '0.00', '30.00')];
    const trend = buildBalanceTrend({ balance: '70.00', daily, openedAt: '2026-10-24T03:00:00Z' });
    assert.deepEqual(trend.points, [{ date: '2026-10-24', balance: '100.00' }, { date: '2026-10-25', balance: '70.00' }]);
    assert.equal(trend.change, '70.00');
});

test('the opening day is a Singapore day, not a UTC day', () => {
    const daily = [day('2026-10-24'), day('2026-10-25')];
    // 17:00 UTC on the 24th is 01:00 on the 25th in Singapore.
    const trend = buildBalanceTrend({ balance: '1.00', daily, openedAt: '2026-10-24T17:00:00Z' });
    assert.deepEqual(trend.points.map(point => point.date), ['2026-10-25']);
});

test('an account opened after every day of the window has no trend, and an unreadable opening time is ignored', () => {
    const daily = [day('2026-10-24'), day('2026-10-25')];
    assert.equal(buildBalanceTrend({ balance: '1.00', daily, openedAt: '2026-11-01T00:00:00Z' }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily, openedAt: 'not a date' }).points.length, 2);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily }).points.length, 2);
});

test('no trend is drawn rather than a wrong one: no balance, no days, or any malformed amount or date', () => {
    const ok = [day('2026-10-25')];
    assert.equal(buildBalanceTrend({ balance: null, daily: ok }), null);
    assert.equal(buildBalanceTrend({ balance: undefined, daily: ok }), null);
    assert.equal(buildBalanceTrend({ balance: '12.345', daily: ok }), null);
    assert.equal(buildBalanceTrend({ balance: 'abc', daily: ok }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily: [] }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily: null }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily: [day('2026-10-24'), day('2026-10-25', 'x')] }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily: [{ date: '25 Oct', deposits: '0.00', withdrawals: '0.00' }] }), null);
    assert.equal(buildBalanceTrend({ balance: '1.00', daily: [null] }), null);
    assert.equal(buildBalanceTrend(), null);
});

test('the input is not changed', () => {
    const daily = Object.freeze([Object.freeze(day('2026-10-24', '1.00')), Object.freeze(day('2026-10-25'))]);
    assert.doesNotThrow(() => buildBalanceTrend({ balance: '5.00', daily }));
});
