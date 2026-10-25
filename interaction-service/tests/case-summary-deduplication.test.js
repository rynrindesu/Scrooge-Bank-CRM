'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { caseSummaryDeduplicationId } = require('../src/snapshot');

const CLIENT_ID = 'c0000000-0000-4000-8000-000000000001';

test('case-summary deduplication ID is stable for the same source version', () => {
  const sourceVersion = new Date('2026-10-18T01:02:03.000Z');

  assert.equal(
    caseSummaryDeduplicationId(CLIENT_ID, sourceVersion),
    caseSummaryDeduplicationId(CLIENT_ID, sourceVersion.toISOString()),
  );
});

test('case-summary deduplication ID changes for a newer interaction', () => {
  const first = caseSummaryDeduplicationId(CLIENT_ID, '2026-10-18T01:02:03.000Z');
  const second = caseSummaryDeduplicationId(CLIENT_ID, '2026-10-18T01:02:04.000Z');

  assert.notEqual(first, second);
});

test('case-summary deduplication ID is stable when there are no interactions', () => {
  assert.equal(
    caseSummaryDeduplicationId(CLIENT_ID, null),
    caseSummaryDeduplicationId(CLIENT_ID, undefined),
  );
});
