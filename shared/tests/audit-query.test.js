'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuditLogQuery } = require('../audit/validation');
const { buildAuditLogQueries } = require('../audit/query');

function build(query = {}) {
  return buildAuditLogQueries(parseAuditLogQuery(query));
}

function whereClause(text) {
  const match = text.match(/\bWHERE\b([\s\S]*?)(?:\bORDER BY\b|$)/);
  return match ? match[1].trim() : '';
}

function assertSameFiltering({ list, count }) {
  assert.equal(whereClause(list.text), whereClause(count.text));
  assert.deepEqual(list.values.slice(0, -2), count.values);
  assert.doesNotMatch(count.text, /\b(?:ORDER BY|LIMIT|OFFSET)\b/);
  for (const query of [list, count]) {
    const placeholders = [...query.text.matchAll(/\$(\d+)/g)].map(match => Number(match[1]));
    assert.deepEqual(placeholders, query.values.map((_, index) => index + 1));
  }
}

test('defaults exclude the marker and prepare page 1 with 20 items', () => {
  const queries = build();
  assert.equal(whereClause(queries.list.text), 'entity_id <> $1');
  assert.deepEqual(queries.count, {
    text: 'SELECT COUNT(*) AS total_items FROM audit_log WHERE entity_id <> $1',
    values: ['audit_log'],
  });
  assert.deepEqual(queries.list.values, ['audit_log', 20, '0']);
  assert.match(queries.list.text, /LIMIT \$2 OFFSET \$3$/);
  assertSameFiltering(queries);
});

test('includeAuditReads=true removes only the marker exclusion', () => {
  const queries = build({ includeAuditReads: 'true' });
  assert.equal(whereClause(queries.list.text), '');
  assert.deepEqual(queries.count.values, []);
  assert.deepEqual(queries.list.values, [20, '0']);
  assert.match(queries.list.text, /LIMIT \$1 OFFSET \$2$/);
  assertSameFiltering(queries);

  const filtered = build({ includeAuditReads: 'true', entityId: 'audit_log', crudAction: 'Read' });
  assert.equal(whereClause(filtered.list.text), 'entity_id = $1 AND crud_action = $2');
  assert.deepEqual(filtered.count.values, ['audit_log', 'Read']);
  assertSameFiltering(filtered);
});

test('explicit false keeps the default exclusion without hiding all Read actions', () => {
  const queries = build({ includeAuditReads: 'false', crudAction: 'Read', entityId: 'customer-1' });
  assert.equal(whereClause(queries.list.text),
    'entity_id <> $1 AND entity_id = $2 AND crud_action = $3');
  assert.deepEqual(queries.count.values, ['audit_log', 'customer-1', 'Read']);
  assertSameFiltering(queries);
});

test('list-read filtering is independent of audit reads and applied before pagination and counting', () => {
  const filtered = build({ includeListReads: 'false', includeAuditReads: 'true', page: '2', pageSize: '3' });
  assert.match(filtered.list.text, /NOT \(crud_action = 'Read'/);
  assert.match(filtered.list.text, /CASE current_schema\(\)/);
  assertSameFiltering(filtered);
  assert.deepEqual(filtered.list.values, [3, '3']);
  assert.doesNotMatch(build({ includeListReads: 'true' }).list.text, /current_schema|pg_input_is_valid/);
});

for (const [field, value, condition] of [
  ['entityId', 'customer-1', 'entity_id = $2'],
  ['agentId', 'system:ingestion', 'agent_id = $2'],
  ['crudAction', 'Update', 'crud_action = $2'],
  ['attributeName', 'email', 'attribute_name = $2'],
  ['from', '2026-10-16T08:00:00.123456Z', 'date_time >= $2::timestamptz'],
  ['to', '2026-10-17T08:00:00+00:00', 'date_time <= $2::timestamptz'],
]) {
  test(`${field} independently adds its parameterised condition`, () => {
    const queries = build({ [field]: value });
    assert.equal(whereClause(queries.list.text), `entity_id <> $1 AND ${condition}`);
    assert.deepEqual(queries.count.values, ['audit_log', value]);
    assert.ok(!queries.list.text.includes(value));
    assert.ok(!queries.count.text.includes(value));
    assertSameFiltering(queries);
  });
}

test('all filters combine with AND and pagination values belong only to the list', () => {
  const queries = build({
    entityId: 'customer-1', agentId: 'service-client-123', crudAction: 'Update',
    attributeName: 'email', from: '2026-10-16T00:00:00Z', to: '2026-10-17T00:00:00Z',
    page: '3', pageSize: '10',
  });
  assert.equal(whereClause(queries.list.text), [
    'entity_id <> $1', 'entity_id = $2', 'agent_id = $3', 'crud_action = $4',
    'attribute_name = $5', 'date_time >= $6::timestamptz', 'date_time <= $7::timestamptz',
  ].join(' AND '));
  assert.deepEqual(queries.count.values, [
    'audit_log', 'customer-1', 'service-client-123', 'Update', 'email',
    '2026-10-16T00:00:00Z', '2026-10-17T00:00:00Z',
  ]);
  assert.deepEqual(queries.list.values, [...queries.count.values, 10, '20']);
  assert.match(queries.list.text, /LIMIT \$8 OFFSET \$9$/);
  assertSameFiltering(queries);
});

test('empty and whitespace-only exact-match filters are preserved', () => {
  const queries = build({ entityId: '', agentId: ' ', attributeName: '' });
  assert.equal(whereClause(queries.list.text),
    'entity_id <> $1 AND entity_id = $2 AND agent_id = $3 AND attribute_name = $4');
  assert.deepEqual(queries.count.values, ['audit_log', '', ' ', '']);
  assertSameFiltering(queries);
});

test('SQL-looking strings remain values and cannot change SQL or table selection', () => {
  const attack = "x'; DELETE FROM other_schema.audit_log; --";
  const queries = build({ entityId: attack, agentId: attack, attributeName: attack });
  for (const query of [queries.list, queries.count]) {
    assert.ok(!query.text.includes(attack));
    assert.doesNotMatch(query.text, /other_schema|DELETE|;/);
  }
  assert.deepEqual(queries.count.values, ['audit_log', attack, attack, attack]);
  assertSameFiltering(queries);
});

test('list selects the required stored columns and has deterministic descending ordering', () => {
  const { list, count } = build();
  const compact = list.text.replace(/\s+/g, ' ');
  assert.match(compact, /^SELECT log_id, crud_action, entity_id, attribute_name, before_value, after_value, agent_id, date_time FROM audit_log /);
  assert.match(compact, /ORDER BY date_time DESC, log_id DESC LIMIT/);
  for (const query of [list, count]) {
    assert.equal((query.text.match(/\bFROM audit_log\b/g) || []).length, 1);
    assert.doesNotMatch(query.text, /\b(?:JOIN|UNION|INSERT|UPDATE|DELETE)\b/i);
  }
});

test('large valid pages retain exact offsets beyond Number.MAX_SAFE_INTEGER', () => {
  const queries = build({ page: String(Number.MAX_SAFE_INTEGER), pageSize: '100' });
  assert.deepEqual(queries.list.values, ['audit_log', 100, '900719925474099000']);
  assertSameFiltering(queries);
});

test('every combination of optional conditions keeps count and list filtering identical', () => {
  const optional = [
    ['entityId', 'customer-1'], ['agentId', 'agent-1'], ['crudAction', 'Read'],
    ['attributeName', 'email'], ['from', '2026-10-16T00:00:00Z'],
    ['to', '2026-10-17T00:00:00Z'],
    ['includeListReads', 'false'],
  ];
  for (const includeAuditReads of ['false', 'true']) {
    for (let mask = 0; mask < 2 ** optional.length; mask += 1) {
      const query = { includeAuditReads };
      optional.forEach(([field, value], index) => {
        if (mask & (1 << index)) query[field] = value;
      });
      assertSameFiltering(build(query));
    }
  }
});

test('building queries leaves filters unchanged and produces independent parameter arrays', () => {
  const filters = Object.freeze(parseAuditLogQuery({ entityId: 'customer-1', page: '2' }));
  const before = { ...filters };
  const first = buildAuditLogQueries(filters);
  const second = buildAuditLogQueries(filters);
  assert.deepEqual(filters, before);
  assert.deepEqual(first, second);
  assert.notStrictEqual(first.list.values, first.count.values);
  first.list.values[0] = 'changed';
  assert.equal(first.count.values[0], 'audit_log');
  assert.equal(second.list.values[0], 'audit_log');
});
