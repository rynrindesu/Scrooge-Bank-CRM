import test from 'node:test';
import assert from 'node:assert/strict';
import { datePartsToIso, dateValidityMessage, enterDateDigits, formatDateOnly, padDatePart, parseIsoDate, parsePastedDate } from '../src/date-utils.js';

test('calendar dates render consistently without local timezone shifts', () => {
    assert.equal(formatDateOnly('2026-10-30'), '30 Oct 2026');
});

test('a typed date only becomes a value once it is complete and real', () => {
    assert.equal(datePartsToIso({ day: '09', month: '10', year: '2025' }), '2025-10-09');
    assert.equal(datePartsToIso({ day: '9', month: '1', year: '2025' }), '2025-01-09');
    assert.equal(datePartsToIso({ day: '09', month: '10', year: '202' }), '');
    assert.equal(datePartsToIso({ day: '31', month: '02', year: '2025' }), '');
    assert.equal(datePartsToIso({ day: '29', month: '02', year: '2024' }), '2024-02-29');
    assert.equal(datePartsToIso({ day: '00', month: '10', year: '2025' }), '');
    assert.equal(datePartsToIso({ day: '10', month: '13', year: '2025' }), '');
});

test('existing values split into day, month and year', () => {
    assert.deepEqual(parseIsoDate('2025-10-09'), { day: '09', month: '10', year: '2025' });
    assert.deepEqual(parseIsoDate('2025-10-09T00:00:00Z'), { day: '09', month: '10', year: '2025' });
    assert.deepEqual(parseIsoDate(''), { day: '', month: '', year: '' });
});

test('a fifth year digit pushes off the first so the year stays at four', () => {
    assert.deepEqual(enterDateDigits('year', '12345', '1234'), { value: '2345', advance: false });
    assert.deepEqual(enterDateDigits('year', '199', '19'), { value: '199', advance: false });
});

test('day and month advance when no further digit could follow', () => {
    assert.deepEqual(enterDateDigits('day', '1', ''), { value: '1', advance: false });
    assert.deepEqual(enterDateDigits('day', '3', ''), { value: '3', advance: false });
    assert.deepEqual(enterDateDigits('day', '4', ''), { value: '04', advance: true });
    assert.deepEqual(enterDateDigits('day', '12', '1'), { value: '12', advance: true });
    assert.deepEqual(enterDateDigits('month', '1', ''), { value: '1', advance: false });
    assert.deepEqual(enterDateDigits('month', '2', ''), { value: '02', advance: true });
});

test('deleting or typing a non-digit never advances', () => {
    assert.deepEqual(enterDateDigits('day', '5', '15'), { value: '5', advance: false });
    assert.deepEqual(enterDateDigits('day', '09a', '09'), { value: '09', advance: false });
});

test('single digits are padded when leaving a segment, except a lone zero', () => {
    assert.equal(padDatePart('day', '9'), '09');
    assert.equal(padDatePart('day', '0'), '0');
    assert.equal(padDatePart('year', '9'), '9');
});

test('pasted dates are read as day first', () => {
    assert.deepEqual(parsePastedDate(' 09/10/2025 '), { day: '09', month: '10', year: '2025' });
    assert.deepEqual(parsePastedDate('2025-10-09'), { day: '09', month: '10', year: '2025' });
    assert.equal(parsePastedDate('09'), null);
});

test('partly typed and out-of-range dates are reported, empty ones are left to required', () => {
    const october = { day: '09', month: '10', year: '2025' };
    assert.equal(dateValidityMessage({ day: '', month: '', year: '' }), '');
    assert.equal(dateValidityMessage(october), '');
    assert.match(dateValidityMessage({ ...october, year: '20' }), /dd\/mm\/yyyy/);
    assert.equal(dateValidityMessage(october, { min: '2025-10-10' }), 'Enter a date on or after 10/10/2025.');
    assert.equal(dateValidityMessage(october, { max: '2025-10-08' }), 'Enter a date on or before 08/10/2025.');
});
