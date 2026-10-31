import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDateOnly } from '../src/date-utils.js';

test('calendar dates render consistently without local timezone shifts', () => {
    assert.equal(formatDateOnly('2026-10-30'), '30 Oct 2026');
});