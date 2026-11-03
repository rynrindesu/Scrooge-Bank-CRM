'use strict';
/**
 * Tests the whole web app through real HTTP calls (a test server, a fake database, fake tokens).
 * Checks who is allowed in:
 *   - /health is open to everyone
 *   - every other route needs a valid token (no token or a bad token gives 401)
 *   - unknown routes give the standard "not found" error
 *   - the ingestion batch history is Admin only (Agents and service tokens get 403)
 *   - an Admin can list batches and open one, and a bad filter gives 400
 *   - the run status (following a run just asked for) is Admin only, and writes no audit entry
 *   - a client's transactions: an assigned Agent, an Admin or an internal service
 *   - an account's transactions: an assigned Agent only
 * Does not check the details of the data; the other two test files do that.
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createClientAccess } = require('../src/lib/client-access');

const userId = '22222222-2222-4222-8222-222222222222';
const payloads = {
  agent: { sub: userId, iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: userId, iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  service: { client_id: 'internal', scope: 'crm/internal' },
};
const verifier = {
  verify: async (token) => {
    if (!payloads[token]) throw new Error('bad signature');
    return payloads[token];
  },
};

const batchRow = {
  batch_id: '11111111-1111-4111-8111-111111111111', source_file: null, start_time: new Date('2026-10-04T18:00:03Z'),
  end_time: new Date('2026-10-04T18:00:09Z'), status: 'Failed', records_processed: 0, records_accepted: 0,
  records_rejected: 0, triggered_by: 'EventDriven', error_message: 'SFTP connection failed',
  checksum: null, rejection_details: [],
};
const txRow = {
  transaction_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', client_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  account_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', transaction_type: 'Deposit', amount: '250.00',
  date: new Date('2026-10-04T08:30:00Z'), status: 'Completed', batch_id: batchRow.batch_id,
};
const audits = [];
// The real check, with a fake client-service: the Agent in the token is assigned to client aaaaaaaa-... and to no other.
const fakeAccess = createClientAccess({
  baseUrl: 'http://client-service.test',
  call: async (url) => ({
    data: { assignedAgentId: url.endsWith('/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') ? userId : 'another-agent' },
  }),
});
const OWN_ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_ACCOUNT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const EMPTY_ACCOUNT = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const fakeDb = {
  query: async (sql, params) => ({
    rows: /^SELECT client_id FROM transaction WHERE account_id/.test(sql)
      ? ({ [OWN_ACCOUNT]: [{ client_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
           [OTHER_ACCOUNT]: [{ client_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }] }[params[0]] || [])
      : /FROM transaction t/.test(sql)
      ? [{ ...txRow, source_file: 'raw/transactions/2026/10/04/transactions_20261004.csv', created_at: new Date('2026-10-04T18:00:09Z') }]
      : [batchRow],
  }),
  withTransaction: async (fn) => fn({
    query: async (sql) => {
      if (/count\(\*\)/.test(sql)) return { rows: [{ count: 1 }] };
      return { rows: /FROM transaction\b/.test(sql) ? [txRow] : [batchRow] };
    },
  }),
  writeAudit: async (tx, entry) => {
    audits.push(entry);
  },
};

async function withServer(fn) {
  // Client-service's currencies are faked, so the Admin list is tested through the real app without any network.
  const accountCurrency = { lookup: async () => new Map([['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'SGD']]) };
  const app = createApp({ db: fakeDb, verifier, checkActive: async () => true, clientAccess: fakeAccess, accountCurrency });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, token) =>
    fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  try {
    await fn(call);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /health is public', async () => {
  await withServer(async (call) => {
    const res = await call('/health');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('every other route needs a valid token', async () => {
  await withServer(async (call) => {
    assert.equal((await call('/api/transactions')).status, 401);
    assert.equal((await call('/api/transactions', 'tampered')).status, 401);
  });
});

test('a valid user token on an unknown route gets the standard NOT_FOUND error', async () => {
  await withServer(async (call) => {
    const res = await call('/api/does-not-exist', 'agent');
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error?.code ?? body.code, 'NOT_FOUND');
  });
});

test('a service token is refused on routes that are not listed in serviceRoutes', async () => {
  await withServer(async (call) => {
    assert.equal((await call('/api/does-not-exist', 'service')).status, 403);
  });
});

test('ingestion batch history is Admin only', async () => {
  await withServer(async (call) => {
    for (const path of ['/api/admin/ingestion-batches', '/api/admin/ingestion-batches/11111111-1111-4111-8111-111111111111']) {
      assert.equal((await call(path)).status, 401, `${path} without a token`);
      assert.equal((await call(path, 'agent')).status, 403, `${path} as an Agent`);
      assert.equal((await call(path, 'service')).status, 403, `${path} with a service token`);
    }
  });
});

test('the run status is Admin only, and following a run writes no audit entry', async () => {
  await withServer(async (call) => {
    const path = `/api/transactions/ingest/status?since=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`;
    assert.equal((await call(path)).status, 401, 'without a token');
    assert.equal((await call(path, 'agent')).status, 403, 'as an Agent');
    assert.equal((await call(path, 'service')).status, 403, 'with a service token');
    const before = audits.length;
    const res = await call(path, 'admin');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).items[0].errorMessage, 'SFTP connection failed');
    assert.equal(audits.length, before, 'checking on a run is not audited');
    assert.equal((await call('/api/transactions/ingest/status', 'admin')).status, 400, 'since is required');
  });
});

test('an Admin can list and open an ingestion batch', async () => {
  await withServer(async (call) => {
    const list = await call('/api/admin/ingestion-batches?status=Failed', 'admin');
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.equal(body.totalItems, 1);
    assert.equal(body.items[0].errorMessage, 'SFTP connection failed');
    const one = await call('/api/admin/ingestion-batches/11111111-1111-4111-8111-111111111111', 'admin');
    assert.equal(one.status, 200);
    assert.deepEqual((await one.json()).rejectionDetails, []);
    assert.equal((await call('/api/admin/ingestion-batches?status=Done', 'admin')).status, 400);
    // Each successful read by the Admin was audited, with the Admin's id from the token.
    assert.deepEqual(audits.map((a) => [a.crudAction, a.entityId, a.agentId]), [
      ['Read', 'ingestion-batches:list', '22222222-2222-4222-8222-222222222222'],
      ['Read', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
    ]);
  });
});

test('all transactions is Admin only', async () => {
  await withServer(async (call) => {
    assert.equal((await call('/api/admin/transactions')).status, 401);
    assert.equal((await call('/api/admin/transactions', 'agent')).status, 403);
    assert.equal((await call('/api/admin/transactions', 'service')).status, 403);
  });
});

test('an Admin can list transactions, and the read is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call('/api/admin/transactions?status=Completed&transactionType=Deposit', 'admin');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.totalItems, 1);
    assert.deepEqual(body.items[0], {
      transactionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      transactionType: 'Deposit',
      amount: '250.00',
      date: '2026-10-04T08:30:00.000Z',
      status: 'Completed',
      batchId: '11111111-1111-4111-8111-111111111111',
      currency: 'SGD',
    });
    assert.equal((await call('/api/admin/transactions?clientId=nope', 'admin')).status, 400);
    assert.deepEqual(
      audits.slice(before).map((a) => [a.crudAction, a.entityId, a.agentId]),
      [['Read', 'transactions:list', '22222222-2222-4222-8222-222222222222']],
    );
  });
});

test('transaction detail: 401 without a token, 403 for a service token, an Admin can open it', async () => {
  await withServer(async (call) => {
    const path = '/api/transactions/cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, 'service')).status, 403);
    const before = audits.length;
    assert.equal((await call(path, 'admin')).status, 200);
    assert.deepEqual(audits.slice(before).map((a) => [a.crudAction, a.agentId]), [['Read', userId]]);
  });
});

test('an Agent can open the transaction of their client, and the view is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call('/api/transactions/cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'agent');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.transactionId, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.equal(body.sourceFile, 'raw/transactions/2026/10/04/transactions_20261004.csv');
    assert.equal(body.ingestedAt, '2026-10-04T18:00:09.000Z');
    assert.deepEqual(
      audits.slice(before).map((a) => [a.crudAction, a.entityId, a.agentId]),
      [['Read', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userId]],
    );
    assert.equal((await call('/api/transactions/not-a-uuid', 'agent')).status, 400);
  });
});

const OWN_CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CLIENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

test('client transactions: 401 without a token, an Admin can read any client', async () => {
  await withServer(async (call) => {
    const path = `/api/clients/${OWN_CLIENT}/transactions`;
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, 'admin')).status, 200);
    assert.equal((await call(`/api/clients/${OTHER_CLIENT}/transactions`, 'admin')).status, 200);
  });
});

test('an Agent reads the transactions of their own client, and the view is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call(`/api/clients/${OWN_CLIENT}/transactions?pageSize=5`, 'agent');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.totalItems, 1);
    assert.equal(body.items[0].clientId, OWN_CLIENT);
    assert.deepEqual(
      audits.slice(before).map((a) => [a.crudAction, a.entityId, a.agentId]),
      [['Read', OWN_CLIENT, userId]],
    );
  });
});

test('an Agent cannot read another Agent\'s client, and nothing is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    assert.equal((await call(`/api/clients/${OTHER_CLIENT}/transactions`, 'agent')).status, 403);
    assert.equal(audits.length, before);
  });
});

test('an internal service token reads a client\'s transactions, and the read is not audited here', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call(`/api/clients/${OTHER_CLIENT}/transactions?page=1&pageSize=10`, 'service');
    assert.equal(res.status, 200);
    assert.equal(audits.length, before, 'the calling service audits the person, not this service');
  });
});

test('client transactions: a malformed client id or filter gives 400', async () => {
  await withServer(async (call) => {
    assert.equal((await call('/api/clients/not-a-uuid/transactions', 'agent')).status, 400);
    assert.equal((await call(`/api/clients/${OWN_CLIENT}/transactions?status=Done`, 'agent')).status, 400);
    assert.equal((await call(`/api/clients/${OWN_CLIENT}/transactions?clientId=${OTHER_CLIENT}`, 'agent')).status, 400);
  });
});

test('listing the client route for service tokens does not open any other route to them', async () => {
  await withServer(async (call) => {
    for (const path of [
      '/api/transactions/cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      '/api/admin/transactions',
      '/api/admin/ingestion-batches',
      `/api/clients/${OWN_CLIENT}`,
      `/api/clients/${OWN_CLIENT}/accounts`,
    ]) {
      assert.equal((await call(path, 'service')).status, 403, path);
    }
  });
});

test('account transactions: 401 without a token, 200 for an Admin, 403 for a service token', async () => {
  await withServer(async (call) => {
    const path = `/api/accounts/${OWN_ACCOUNT}/transactions`;
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, 'admin')).status, 200);
    assert.equal((await call(`/api/accounts/${OTHER_ACCOUNT}/transactions`, 'admin')).status, 200);
    assert.equal((await call(path, 'service')).status, 403);
  });
});

test('an Agent reads an account of their own client, and the view is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call(`/api/accounts/${OWN_ACCOUNT}/transactions?status=Completed`, 'agent');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).totalItems, 1);
    assert.deepEqual(
      audits.slice(before).map((a) => [a.crudAction, a.entityId, a.agentId]),
      [['Read', OWN_ACCOUNT, userId]],
    );
  });
});

test('an Agent cannot read an account of another Agent\'s client, and nothing is audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    assert.equal((await call(`/api/accounts/${OTHER_ACCOUNT}/transactions`, 'agent')).status, 403);
    assert.equal(audits.length, before);
  });
});

test('an account with no transactions is an empty 200 and is not audited', async () => {
  await withServer(async (call) => {
    const before = audits.length;
    const res = await call(`/api/accounts/${EMPTY_ACCOUNT}/transactions`, 'agent');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { items: [], page: 1, pageSize: 20, totalItems: 0 });
    assert.equal(audits.length, before);
  });
});

test('account transactions: a malformed id or an unsupported filter gives 400', async () => {
  await withServer(async (call) => {
    assert.equal((await call('/api/accounts/nope/transactions', 'agent')).status, 400);
    assert.equal((await call(`/api/accounts/${OWN_ACCOUNT}/transactions?accountId=${OWN_ACCOUNT}`, 'agent')).status, 400);
  });
});

test('client transaction summary: Agent (own client) or Admin, never a service token', async () => {
  await withServer(async (call) => {
    const path = `/api/clients/${OWN_CLIENT}/transactions/summary`;
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, 'service')).status, 403);
    assert.equal((await call(path, 'admin')).status, 200);
    assert.equal((await call(`/api/clients/${OTHER_CLIENT}/transactions/summary`, 'admin')).status, 200);
    assert.equal((await call(`/api/clients/${OTHER_CLIENT}/transactions/summary`, 'agent')).status, 403);
    assert.equal((await call(`${path}?days=500`, 'agent')).status, 400);
    const before = audits.length;
    const res = await call(`${path}?days=7`, 'agent');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.days, 7);
    assert.equal(body.daily.length, 7);
    assert.equal(body.netFlow, '0.00');
    assert.deepEqual(audits.slice(before).map((a) => [a.crudAction, a.entityId, a.agentId]), [['Read', OWN_CLIENT, userId]]);
  });
});
