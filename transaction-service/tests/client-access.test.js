'use strict';
/**
 * Tests the check "may this user see this client's data?" (src/lib/client-access.js):
 *   - an Admin is always allowed, without asking client-service
 *   - allowed only when client-service says the client is assigned to that Agent
 *   - denied when CLIENT_SERVICE_URL is not set, or client-service refuses or does not know the client
 *   - a client-service outage is passed on, not reported as "forbidden"
 *   - the call goes to the right URL, once, with a short timeout
 * client-service is a fake here; nothing is called over the network.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClientAccess } = require('../src/lib/client-access');
const { AppError } = require('@crm/shared');

const AGENT = { userId: '22222222-2222-4222-8222-222222222222' };
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BASE = 'http://client-service.internal:3002';

const answering = (data) => {
  const calls = [];
  return { calls, call: async (url, options) => (calls.push({ url, options }), { status: 200, data }) };
};
const failing = (code) => ({ call: async () => { throw new AppError(code, 'upstream said so'); } });

test('the Agent the client is assigned to is allowed, and the call is made once with a short timeout', async () => {
  const { call, calls } = answering({ clientId: CLIENT, assignedAgentId: AGENT.userId });
  const access = createClientAccess({ call, baseUrl: BASE });
  assert.equal(await access.canViewClient(AGENT, CLIENT), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/clients/${CLIENT}`);
  assert.deepEqual(calls[0].options, { timeoutMs: 3000, retries: 1 });
});

test('another Agent is denied', async () => {
  const { call } = answering({ clientId: CLIENT, assignedAgentId: '99999999-9999-4999-8999-999999999999' });
  assert.equal(await createClientAccess({ call, baseUrl: BASE }).canViewClient(AGENT, CLIENT), false);
});

test('a missing or malformed answer is a denial', async () => {
  for (const data of [null, {}, { assignedAgentId: 5 }, { assignedAgentId: null }]) {
    const { call } = answering(data);
    assert.equal(await createClientAccess({ call, baseUrl: BASE }).canViewClient(AGENT, CLIENT), false);
  }
});

test('with no CLIENT_SERVICE_URL nobody is allowed, and client-service is not called', async () => {
  const { call, calls } = answering({ assignedAgentId: AGENT.userId });
  const access = createClientAccess({ call, baseUrl: '' });
  assert.equal(await access.canViewClient(AGENT, CLIENT), false);
  assert.equal(calls.length, 0);
});

test('an unknown user is denied without a call', async () => {
  const { call, calls } = answering({ assignedAgentId: AGENT.userId });
  const access = createClientAccess({ call, baseUrl: BASE });
  assert.equal(await access.canViewClient(null, CLIENT), false);
  assert.equal(await access.canViewClient({}, CLIENT), false);
  assert.equal(calls.length, 0);
});

test('client-service refusing the call, or not knowing the client, is a denial', async () => {
  for (const code of ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHENTICATED']) {
    assert.equal(await createClientAccess({ ...failing(code), baseUrl: BASE }).canViewClient(AGENT, CLIENT), false, code);
  }
});

test('a client-service outage is passed on as DEPENDENCY_UNAVAILABLE', async () => {
  const access = createClientAccess({ ...failing('DEPENDENCY_UNAVAILABLE'), baseUrl: BASE });
  await assert.rejects(access.canViewClient(AGENT, CLIENT), { code: 'DEPENDENCY_UNAVAILABLE' });
});

test('the client id is encoded in the URL and a trailing slash on the base is ignored', async () => {
  const { call, calls } = answering({ assignedAgentId: AGENT.userId });
  const access = createClientAccess({ call, baseUrl: `${BASE}/` });
  await access.canViewClient(AGENT, 'a/b?c');
  assert.equal(calls[0].url, `${BASE}/api/clients/a%2Fb%3Fc`);
});

test('an Admin is allowed for any client without calling client-service', async () => {
  const { call, calls } = answering({ assignedAgentId: 'someone-else' });
  const access = createClientAccess({ call, baseUrl: BASE });
  assert.equal(await access.canViewClient({ userId: AGENT.userId, role: 'Admin' }, CLIENT), true);
  assert.equal(calls.length, 0);
});
