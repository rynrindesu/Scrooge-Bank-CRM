'use strict';
/**
 * Tests the checks on a list request's query string (src/lib/pagination.js):
 *   - defaults when nothing is sent (page 1, 20 per page) and the right offset for later pages
 *   - rejects bad page numbers, page sizes over 100, unknown filters and unknown status values
 *   - accepts a date or a UTC timestamp for from/to, and rejects impossible dates
 *     or a range that runs backwards
 *   - reports every problem at once, and never repeats back what the caller sent
 * Pure checks only: no database, no web server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseListQuery } = require('../src/lib/pagination');

const spec = { enums: { status: ['Successful', 'Failed'] }, dateRange: true };
const problemsOf = (query, s = spec) => {
  try {
    parseListQuery(query, s);
  } catch (e) {
    assert.equal(e.code, 'VALIDATION_FAILED');
    return e.details;
  }
  assert.fail('expected VALIDATION_FAILED');
};

test('defaults: page 1, pageSize 20, no filters', () => {
  const q = parseListQuery({}, spec);
  assert.deepEqual(q, { page: 1, pageSize: 20, offset: 0, filters: {}, from: null, to: null });
});

test('page and pageSize give the right offset', () => {
  const q = parseListQuery({ page: '3', pageSize: '50' }, spec);
  assert.equal(q.offset, 100);
});

test('page and pageSize must be positive integers, pageSize at most 100', () => {
  for (const bad of [{ page: '0' }, { page: '-1' }, { page: 'abc' }, { pageSize: '1.5' }, { pageSize: '101' }]) {
    assert.ok(problemsOf(bad).length >= 1, JSON.stringify(bad));
  }
});

test('an array or object query value is rejected, not coerced', () => {
  assert.ok(problemsOf({ page: ['1', '2'] }).length >= 1);
  assert.ok(problemsOf({ status: { $ne: 'x' } }).length >= 1);
});

test('status must be one of the allowed values', () => {
  assert.deepEqual(parseListQuery({ status: 'Failed' }, spec).filters, { status: 'Failed' });
  assert.deepEqual(problemsOf({ status: 'Done' }), [{ field: 'status', issue: 'must be one of Successful, Failed' }]);
});

test('unsupported query keys are rejected', () => {
  assert.deepEqual(problemsOf({ sort: 'asc' }), [{ field: 'sort', issue: 'is not a supported filter' }]);
});

test('from and to accept a date or a UTC timestamp; a date alone covers the whole day', () => {
  const q = parseListQuery({ from: '2026-10-04', to: '2026-10-04' }, spec);
  assert.equal(q.from.toISOString(), '2026-10-04T00:00:00.000Z');
  assert.equal(q.to.toISOString(), '2026-10-04T23:59:59.999Z');
  const t = parseListQuery({ from: '2026-10-04T08:30:00Z', to: '2026-10-05T01:00:00.5Z' }, spec);
  assert.equal(t.from.toISOString(), '2026-10-04T08:30:00.000Z');
  assert.equal(t.to.toISOString(), '2026-10-05T01:00:00.500Z');
});

test('impossible or non-UTC dates are rejected', () => {
  for (const bad of ['2026-02-30', '2026-13-01', 'yesterday', '2026-10-04T08:30:00+08:00', '2026-10-04T25:00:00Z']) {
    assert.ok(problemsOf({ from: bad }).length >= 1, bad);
  }
});

test('from after to is rejected', () => {
  assert.deepEqual(problemsOf({ from: '2026-10-05', to: '2026-10-04' }), [
    { field: 'from', issue: 'must not be after to' },
  ]);
});

test('all problems are reported together and the supplied values are never echoed', () => {
  const details = problemsOf({ page: 'x', status: 'secret-value', from: 'nope' });
  assert.equal(details.length, 3);
  assert.ok(!JSON.stringify(details).includes('secret-value'));
});

test('from and to are not accepted unless dateRange is on', () => {
  assert.deepEqual(problemsOf({ from: '2026-10-04' }, { enums: {} }), [
    { field: 'from', issue: 'is not a supported filter' },
  ]);
});

test('uuid filters are accepted in any case, kept in lower case, and refused when malformed', () => {
  const spec2 = { uuids: ['clientId', 'accountId'] };
  const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
  const q = parseListQuery({ clientId: upper }, spec2);
  assert.deepEqual(q.filters, { clientId: upper.toLowerCase() });
  for (const bad of ['not-a-uuid', "1' OR '1'='1", '', ['a', 'b'], { a: 1 }]) {
    assert.deepEqual(problemsOf({ accountId: bad }, spec2), [{ field: 'accountId', issue: 'must be a UUID' }]);
  }
});

test('a uuid filter that was not declared is an unsupported filter', () => {
  assert.deepEqual(problemsOf({ clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, { enums: {} }), [
    { field: 'clientId', issue: 'is not a supported filter' },
  ]);
});
