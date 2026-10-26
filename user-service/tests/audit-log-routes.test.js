'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const auth = require('@crm/shared/auth');
const { createApp } = require('../src/app');

const path = '/api/users/audit-logs';
const ids = {
  admin: '22222222-2222-4222-8222-222222222222',
  root: '33333333-3333-4333-8333-333333333333',
  agent: '44444444-4444-4444-8444-444444444444',
  disabled: '55555555-5555-4555-8555-555555555555',
};

function fixture() {
  const claims = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, {
    sub: id, iat: 100, client_id: 'web',
    'cognito:groups': [name === 'root' ? 'RootAdmin' : name === 'agent' ? 'Agent' : 'Admin'],
  }]));
  claims.service = { client_id: 'internal', scope: 'crm/internal' };
  const records = [
    // Neither row belongs to the ordinary Admin or an Agent: both must be visible.
    { log_id: 'log-2', crud_action: 'Read', entity_id: ids.root, attribute_name: null,
      before_value: null, after_value: null, agent_id: ids.root, date_time: new Date('2026-10-16T08:00:00Z') },
    { log_id: 'log-1', crud_action: 'Create', entity_id: 'system-event', attribute_name: null,
      before_value: null, after_value: 'stored value', agent_id: 'system:import', date_time: new Date('2026-10-16T07:00:00Z') },
  ];
  const queries = [], inserts = [], actorQueries = [], actorAudits = [];
  let poolCalls = 0;
  const pool = { query: async (text, values) => {
    queries.push({ text, values });
    if (text.startsWith('SELECT COUNT(*)')) return { rows: [{ total_items: '2' }] };
    if (text.startsWith('SELECT log_id,')) return { rows: records };
    if (text.startsWith('INSERT INTO ')) {
      inserts.push(values);
      return { rows: [{ log_id: 'read-entry' }] };
    }
    throw new Error('Unexpected audit query');
  } };
  const db = {
    withTransaction: async fn => fn(db),
    writeAudit: async (tx, entry) => { actorAudits.push(entry); },
    getPool: async () => { poolCalls++; return pool; },
    query: async (text, values) => {
      if (text.includes('WHERE user_id = ANY')) {
        actorQueries.push({ text, values });
        return { rows: [
          { user_id: ids.root, first_name: 'Pecky', last_name: 'Tan', role: 'Admin', is_root_admin: true },
          { user_id: ids.agent, first_name: 'Delroy', last_name: 'Lim', role: 'Agent', is_root_admin: false },
          { user_id: ids.disabled, first_name: 'Former', last_name: 'Admin', role: 'Admin', is_root_admin: false },
        ].filter(row => values[0].includes(row.user_id)) };
      }
      assert.ok(text.includes('SELECT u.*'), 'Audit route must not call the user-ID handler');
      const name = Object.keys(ids).find(name => ids[name] === values[0]);
      return { rows: [{ user_id: values[0], role: name === 'agent' ? 'Agent' : 'Admin',
        is_root_admin: name === 'root', status: name === 'disabled' ? 'Disabled' : 'Active',
        tokens_valid_after: 0, auth_sync_pending: false }] };
    },
  };
  const verifier = { verify: async token => {
    if (!claims[token]) throw new Error('Invalid token');
    return claims[token];
  } };
  const { app } = createApp({ db, identity: {}, config: {}, verifier });
  return { app, queries, inserts, records, actorQueries, actorAudits, poolCalls: () => poolCalls };
}

async function start(t, app, route = path) {
  const server = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', error => error ? reject(error) : resolve(server));
    server.on('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (token, suffix = '', method = 'GET') => fetch(`http://127.0.0.1:${server.address().port}${route}${suffix}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('audit-logs precedes the user-ID route and has no explicit serviceRoutes entry', t => {
  let options;
  const authenticate = auth.authenticate;
  t.mock.method(auth, 'authenticate', input => { options = input; return authenticate(input); });
  const { app } = fixture();
  assert.deepEqual(options.serviceRoutes, [{ method: 'GET', path: '/api/users/:userId' }]);
  const paths = app.router.stack.filter(layer => layer.route?.methods.get).map(layer => layer.route.path);
  assert.ok(paths.indexOf(path) >= 0);
  assert.ok(paths.indexOf(path) < paths.indexOf('/api/users/:userId'));
  assert.ok(!paths.includes('/api/user-audit'), 'the legacy audit route must be removed');
});

test('the removed audit endpoint returns 404 for signed-in administrators without reading or writing', async t => {
  const f = fixture();
  const call = await start(t, f.app, '/api/user-audit');
  for (const token of ['admin', 'root']) {
    const response = await call(token);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'NOT_FOUND');
  }
  assert.equal(f.poolCalls(), 0);
  assert.equal(f.queries.length, 0);
  assert.equal(f.inserts.length, 0);
});

test('non-GET audit requests cannot write or delete audit records', async t => {
  const f = fixture();
  const call = await start(t, f.app);
  for (const method of ['POST', 'DELETE']) assert.equal((await call('admin', '', method)).status, 404);
  // PUT matches the generic /api/users/:userId route, whose UUID validation
  // rejects "audit-logs" before any user or audit mutation can run.
  const put = await call('admin', '', 'PUT');
  assert.equal(put.status, 400);
  assert.equal((await put.json()).error.code, 'VALIDATION_FAILED');
  assert.equal(f.poolCalls(), 0);
  assert.equal(f.inserts.length, 0);
});

test('legacy audit filter and cursor names are rejected rather than silently ignored', async t => {
  const f = fixture();
  const call = await start(t, f.app);
  for (const field of ['action', 'actorId', 'targetId', 'cursor']) {
    const response = await call('admin', `?${field}=legacy-value`);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.error.code, 'VALIDATION_FAILED');
    assert.ok(body.error.details.some(detail => detail.field === field));
  }
  assert.equal(f.poolCalls(), 0);
  assert.equal(f.inserts.length, 0);
});

test('Admin and RootAdmin receive the same audit records through the shared handler', async t => {
  const f = fixture();
  const call = await start(t, f.app);
  let expected;
  for (const token of ['admin', 'root']) {
    const response = await call(token);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.items.map(item => item.logId), ['log-2', 'log-1']);
    assert.equal(body.items[0].agentId, ids.root);
    assert.equal(body.items[1].agentId, 'system:import');
    assert.equal(body.items[0].dateTime, '2026-10-16T08:00:00.000Z');
    assert.equal(body.page, 1);
    assert.equal(body.pageSize, 20);
    assert.equal(body.totalItems, 2);
    if (expected) assert.deepEqual(body, expected);
    expected = body;
  }
  assert.equal(f.poolCalls(), 2);
  assert.equal(f.inserts.length, 2);
  assert.deepEqual(f.inserts.map(values => values[5]), [ids.admin, ids.root]);
  assert.deepEqual(f.queries[0], f.queries[3], 'Visibility must not depend on the Admin identity');
  assert.deepEqual(f.queries[1], f.queries[4]);
});

for (const [token, status, code] of [
  [undefined, 401, 'UNAUTHENTICATED'],
  ['tampered', 401, 'UNAUTHENTICATED'],
  ['agent', 403, 'FORBIDDEN'],
  ['service', 403, 'FORBIDDEN'],
  ['disabled', 401, 'UNAUTHENTICATED'],
]) {
  test(`audit-logs rejects ${token || 'missing'} token before validation or audit access`, async t => {
    const f = fixture();
    const call = await start(t, f.app);
    // Invalid input must not be processed until authentication and authorization pass.
    const response = await call(token, '?page=0');
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.error.code, code);
    if (token === 'service') {
      // The parameterized serviceRoutes pattern matches, so requireRole must deny it.
      assert.equal(body.error.message, 'This endpoint requires a signed-in user');
    }
    assert.equal(f.poolCalls(), 0);
    assert.equal(f.queries.length, 0);
    assert.equal(f.inserts.length, 0);
  });
}

test('authorized invalid queries return field-specific 400 without an audit insert', async t => {
  const f = fixture();
  const call = await start(t, f.app);
  const response = await call('admin', '?page=0');
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error.code, 'VALIDATION_FAILED');
  assert.ok(body.error.details.some(detail => detail.field === 'page'));
  assert.equal(f.poolCalls(), 0);
  assert.equal(f.inserts.length, 0);
});

test('audit actor lookup returns only display metadata across management scopes, including disabled users', async t => {
  const f = fixture();
  const call = await start(t, f.app, '/api/users/audit-actors');
  const missing = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  for (const token of ['admin', 'root']) {
    const response = await call(token, `?ids=${ids.root},${ids.agent},${ids.disabled},${missing},${ids.root}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { items: [
      { userId: ids.root, name: 'Pecky Tan', role: 'Root Admin' },
      { userId: ids.agent, name: 'Delroy Lim', role: 'Agent' },
      { userId: ids.disabled, name: 'Former Admin', role: 'Admin' },
    ] });
  }
  assert.deepEqual(f.actorQueries[0].values, [[ids.root, ids.agent, ids.disabled, missing]]);
  assert.equal(f.actorAudits.length, 2);
  assert.equal(f.actorAudits[0].entityId, 'audit_log');
  assert.equal(f.actorAudits[0].afterValue.resultCount, 3);
  assert.deepEqual(f.actorAudits.map(entry => entry.agentId), [ids.admin, ids.root]);
});

test('audit actor lookup rejects unauthorized callers before querying profiles', async t => {
  const f = fixture();
  const call = await start(t, f.app, '/api/users/audit-actors');
  for (const [token, status] of [[undefined, 401], ['tampered', 401], ['agent', 403], ['service', 403], ['disabled', 401]]) {
    assert.equal((await call(token, '?ids=invalid')).status, status);
  }
  assert.equal(f.actorQueries.length, 0);
  assert.equal(f.actorAudits.length, 0);
});

test('audit actor lookup validates its bounded UUID batch and supports empty results', async t => {
  const f = fixture();
  const call = await start(t, f.app, '/api/users/audit-actors');
  for (const query of ['', '?ids=', '?ids=invalid', `?ids=${ids.root}&ids=${ids.agent}`,
    `?ids=${ids.root}&extra=true`, `?ids=${Array(101).fill(ids.root).join(',')}`]) {
    assert.equal((await call('admin', query)).status, 400);
  }
  assert.equal(f.actorQueries.length, 0);
  assert.equal(f.actorAudits.length, 0);
  const response = await call('admin', '?ids=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { items: [] });
});
