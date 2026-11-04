'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuditLogQuery } = require('../audit/validation');
const { AppError } = require('../errors');

const DEFAULTS = { page: 1, pageSize: 20, includeAuditReads: false, includeListReads: true };

function assertInvalid(query, field) {
  assert.throws(() => parseAuditLogQuery(query), error => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.status, 400);
    assert.deepEqual(error.details.map(detail => detail.field), [field]);
    assert.equal(typeof error.details[0].issue, 'string');
    assert.ok(error.details[0].issue.length > 0);
    return true;
  });
}

test('omitted query values receive the specified defaults', () => {
  assert.deepEqual(parseAuditLogQuery(), DEFAULTS);
  assert.deepEqual(parseAuditLogQuery({}), DEFAULTS);
  assert.deepEqual(parseAuditLogQuery({
    page: undefined, pageSize: undefined, includeAuditReads: undefined,
  }), DEFAULTS);
});

test('pagination strings become numbers and pageSize accepts the maximum of 100', () => {
  assert.deepEqual(parseAuditLogQuery({ page: '2', pageSize: '100' }), {
    ...DEFAULTS, page: 2, pageSize: 100,
  });
  assert.equal(parseAuditLogQuery({ pageSize: '1' }).pageSize, 1);
  assert.equal(parseAuditLogQuery({ page: String(Number.MAX_SAFE_INTEGER) }).page,
    Number.MAX_SAFE_INTEGER);
});

test('invalid pagination is rejected rather than truncated, clamped, or defaulted', () => {
  const invalidValues = [
    '', '0', '-1', '1.5', '2abc', '1e2', '0x10', '01', '+1', ' 2', '2 ', '2\n',
    'NaN', 'Infinity', '9007199254740992', '9'.repeat(400),
    2, true, null, ['2'], { value: '2' },
  ];
  for (const field of ['page', 'pageSize']) {
    for (const value of invalidValues) assertInvalid({ [field]: value }, field);
  }
  assertInvalid({ pageSize: '101' }, 'pageSize');
});

test('entityId and agentId accept exact strings through 255 characters', () => {
  for (const field of ['entityId', 'agentId']) {
    for (const value of ['', ' entity with spaces ', 'x'.repeat(255), "x' OR 1=1 --"]) {
      assert.equal(parseAuditLogQuery({ [field]: value })[field], value);
    }
    assertInvalid({ [field]: 'x'.repeat(256) }, field);
  }
});

test('agentId supports system identities and service client IDs without UUID validation', () => {
  for (const agentId of ['system:ingestion', 'service-client-123', 'ordinary-user-id']) {
    assert.equal(parseAuditLogQuery({ agentId }).agentId, agentId);
  }
});

test('attributeName is preserved without adding an unspecified length limit', () => {
  for (const attributeName of ['', ' firstName ', 'x'.repeat(256)]) {
    assert.equal(parseAuditLogQuery({ attributeName }).attributeName, attributeName);
  }
});

test('text filters reject arrays, objects, null, and non-string scalar values', () => {
  for (const field of ['entityId', 'agentId', 'attributeName']) {
    for (const value of [null, 1, false, ['x'], { value: 'x' }]) {
      assertInvalid({ [field]: value }, field);
    }
  }
});

test('crudAction accepts precisely the four specified actions', () => {
  for (const crudAction of ['Create', 'Read', 'Update', 'Delete']) {
    assert.equal(parseAuditLogQuery({ crudAction }).crudAction, crudAction);
  }
  for (const crudAction of ['', 'read', 'READ', 'Upsert', ' Read ', null, 1, ['Read'], {}]) {
    assertInvalid({ crudAction }, 'crudAction');
  }
});

test('includeAuditReads parses only the literal true and false query strings', () => {
  assert.equal(parseAuditLogQuery({ includeAuditReads: 'true' }).includeAuditReads, true);
  assert.equal(parseAuditLogQuery({ includeAuditReads: 'false' }).includeAuditReads, false);
  for (const value of ['', 'TRUE', 'False', '1', '0', ' true ', true, false, null, ['true'], {}]) {
    assertInvalid({ includeAuditReads: value }, 'includeAuditReads');
  }
});

test('includeListReads preserves older API callers and accepts only literal booleans', () => {
  assert.equal(parseAuditLogQuery().includeListReads, true);
  assert.equal(parseAuditLogQuery({ includeListReads: 'false' }).includeListReads, false);
  assert.equal(parseAuditLogQuery({ includeListReads: 'true' }).includeListReads, true);
  for (const value of ['', 'TRUE', '0', ' false ', true, false, null, ['false'], {}]) {
    assertInvalid({ includeListReads: value }, 'includeListReads');
  }
});

test('each timestamp bound can be provided independently and preserves precision', () => {
  for (const field of ['from', 'to']) {
    for (const value of [
      '2026-10-16T08:00:00Z', '2026-10-16T08:00:00.1Z',
      '2026-10-16T08:00:00.123Z', '2026-10-16T08:00:00.123456Z',
      '2026-10-16T08:00:00.123456789Z', '2026-10-16T08:00:00+00:00',
      '2026-10-16T08:00:00.123456+00:00',
      '2024-02-29T23:59:59.999999Z', '2000-02-29T00:00:00Z',
    ]) {
      assert.equal(parseAuditLogQuery({ [field]: value })[field], value);
    }
  }
});

test('invalid timestamps identify the offending bound', () => {
  const invalidValues = [
    '', 'not-a-date', '2026-10-16', '2026-10-16T08:00:00',
    '2026-10-16T08:00:00+08:00', '2026-10-16T08:00:00-01:00',
    '2026-10-16T08:00:00z', '2026-10-16T08:00:00.Z',
    '2026-02-29T08:00:00Z',
    '2026-02-30T08:00:00Z', '1900-02-29T00:00:00Z',
    '2026-04-31T08:00:00Z', '2026-13-01T08:00:00Z',
    '2026-01-00T08:00:00Z', '2026-10-16T24:00:00Z',
    '2026-10-16T08:60:00Z', '2026-10-16T08:00:60Z',
    '0000-01-01T00:00:00Z', ' 2026-10-16T08:00:00Z', '2026-10-16T08:00:00Z\n',
    null, 0, new Date('2026-10-16T08:00:00Z'), ['2026-10-16T08:00:00Z'], {},
  ];
  for (const field of ['from', 'to']) {
    for (const value of invalidValues) assertInvalid({ [field]: value }, field);
  }
});

test('inclusive ranges allow equal timestamps and equivalent fractional representations', () => {
  for (const [from, to] of [
    ['2026-10-16T08:00:00Z', '2026-10-16T08:00:00Z'],
    ['2026-10-16T08:00:00Z', '2026-10-16T08:00:00.000000Z'],
    ['2026-10-16T08:00:00.1Z', '2026-10-16T08:00:00.100000Z'],
    ['2026-10-16T08:00:00.100000Z', '2026-10-16T08:00:00.1Z'],
    ['2026-10-16T08:00:00.123456Z', '2026-10-16T08:00:00.1234560Z'],
    ['2026-10-16T08:00:00.1+00:00', '2026-10-16T08:00:00.100000Z'],
    ['2026-10-16T08:00:00.123455Z', '2026-10-16T08:00:00.123456Z'],
    ['2026-10-16T08:00:00.9Z', '2026-10-16T08:00:01Z'],
    ['2026-10-16T08:00:00Z', '2026-10-17T08:00:00Z'],
  ]) {
    assert.deepEqual(parseAuditLogQuery({ from, to }), { ...DEFAULTS, from, to });
  }
});

test('reversed ranges fail even when bounds differ by only one microsecond', () => {
  for (const [from, to] of [
    ['2026-10-17T08:00:00Z', '2026-10-16T08:00:00Z'],
    ['2026-10-16T08:00:00.123456Z', '2026-10-16T08:00:00.123455Z'],
    ['2026-10-16T08:00:00.100001Z', '2026-10-16T08:00:00.1Z'],
  ]) {
    assertInvalid({ from, to }, 'to');
  }
});

test('all parameters can be combined without mutating the input', () => {
  const query = Object.freeze({
    page: '3', pageSize: '10', includeAuditReads: 'true',
    entityId: ' customer-1 ', agentId: 'system:ingestion', crudAction: 'Update',
    attributeName: 'email', from: '2026-10-16T00:00:00Z', to: '2026-10-17T00:00:00Z',
  });
  assert.deepEqual(parseAuditLogQuery(query), {
    ...query, page: 3, pageSize: 10, includeAuditReads: true, includeListReads: true,
  });
  assert.equal(query.page, '3');
});

test('Express-style null-prototype query objects are supported', () => {
  const query = Object.assign(Object.create(null), { page: '2', entityId: 'customer-1' });
  assert.deepEqual(parseAuditLogQuery(query), { ...DEFAULTS, page: 2, entityId: 'customer-1' });
});

test('malformed query containers and unknown parameters fail with field details', () => {
  for (const query of [null, [], 'page=1', 1, true]) assertInvalid(query, 'query');
  for (const field of ['schema', 'table', 'cursor', 'action', 'actorId', 'targetId']) {
    assertInvalid({ [field]: 'unsupported' }, field);
  }
});
