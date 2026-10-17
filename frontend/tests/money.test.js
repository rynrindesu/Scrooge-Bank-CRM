import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceAsOfLabel, formatMoney, formatSgDate, normalizeAmount } from '../src/money.js';

test('formatMoney adds thousands separators to the string itself, with 2 dp and the currency', () => {
    assert.equal(formatMoney('84210.55', 'SGD'), 'SGD 84,210.55');
    assert.equal(formatMoney('0.00', 'USD'), 'USD 0.00');
    assert.equal(formatMoney('1000', 'EUR'), 'EUR 1,000.00');
    assert.equal(formatMoney('999.5', 'GBP'), 'GBP 999.50');
    assert.equal(formatMoney('1234567.89', 'SGD'), 'SGD 1,234,567.89');
    assert.equal(formatMoney('-150.25', 'SGD'), '-SGD 150.25');
    assert.equal(formatMoney('-1234.00', 'USD'), '-USD 1,234.00');
    assert.equal(formatMoney('-0.00', 'SGD'), 'SGD 0.00');
});

test('values too large for a JS number are formatted exactly', () => {
    assert.equal(Number('123456789012345678.90').toFixed(2), '123456789012345680.00', 'a JS number would lose digits');
    assert.equal(formatMoney('123456789012345678.90', 'SGD'), 'SGD 123,456,789,012,345,678.90');
    assert.equal(formatMoney('-123456789012345678.91', 'SGD'), '-SGD 123,456,789,012,345,678.91');
});

test('initial deposits are normalized to 2 dp strings; invalid amounts are rejected', () => {
    assert.equal(normalizeAmount('1500'), '1500.00');
    assert.equal(normalizeAmount(' 1,500.5 '), '1500.50');
    assert.equal(normalizeAmount('0'), '0.00');
    assert.equal(normalizeAmount('007.10'), '7.10');
    for (const bad of ['', '-1', '1.005', 'abc', '1e3', '12345678901234']) {
        assert.throws(() => normalizeAmount(bad), /0.00 or more/, bad);
    }
});

test('the as-of line uses the earliest balanceAsOf in Singapore time, hidden when every balance is null', () => {
    const accounts = [
        { balance: '1.00', balanceAsOf: '2026-10-16T15:59:59Z' },
        { balance: '2.00', balanceAsOf: '2026-10-15T15:59:59Z' },
        { balance: null, balanceAsOf: null }
    ];
    assert.equal(balanceAsOfLabel(accounts), 'Balance as of 15 Oct 2026');
    // 16:30Z is already the next day in Singapore.
    assert.equal(balanceAsOfLabel([{ balance: '0.00', balanceAsOf: '2026-10-15T16:30:00Z' }]), 'Balance as of 16 Oct 2026');
    assert.equal(balanceAsOfLabel([{ balance: null, balanceAsOf: null }, { balance: null, balanceAsOf: null }]), null);
    assert.equal(balanceAsOfLabel([]), null);
});

test('opening dates are shown as Singapore calendar dates', () => {
    assert.equal(formatSgDate('2024-01-25T03:00:00.000Z'), '25 Jan 2024');
    assert.equal(formatSgDate('2024-01-24T16:30:00.000Z'), '25 Jan 2024', '00:30 in Singapore');
    assert.equal(formatSgDate('not a date'), '—');
});
