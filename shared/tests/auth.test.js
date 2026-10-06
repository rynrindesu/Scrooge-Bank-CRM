'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate, requireRole, requireService } = require('../auth');
const { AppError } = require('../errors');
const { createReq, createRes, run } = require('./helpers');

// Fake verifier: token string decides the payload.
const tokens = {
  agent: { sub: 'agent-1', username: 'agent1', client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: 'admin-1', username: 'admin1', client_id: 'web', 'cognito:groups': ['Admin'] },
  root: { sub: 'root-1', username: 'root', client_id: 'web', 'cognito:groups': ['RootAdmin'] },
  disabled: { sub: 'gone-1', username: 'gone', client_id: 'web', 'cognito:groups': ['Agent'] },
  norole: { sub: 'x-1', username: 'x', client_id: 'web' },
  service: { sub: 'svc', client_id: 'docs-svc', scope: 'crm/internal' },
};
const verifier = { verify: async (t) => { if (!tokens[t]) throw new Error('bad token'); return tokens[t]; } };

const mw = authenticate({
  verifier,
  serviceClientIds: ['docs-svc'],
  checkActive: async (userId) => userId !== 'gone-1',
  serviceRoutes: [{ method: 'POST', path: '/api/clients' }, { method: 'GET', path: '/api/users/:userId' }],
});

const call = (path, token, method = 'GET') => {
  const req = createReq({ method, path, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return run(mw, req, createRes()).then((r) => ({ req, r }));
};

const errCode = (r) => (r.err instanceof AppError ? r.err.code : r.err);

test('no token → UNAUTHENTICATED', async () => {
  const { r } = await call('/api/clients/1', null);
  assert.equal(errCode(r), 'UNAUTHENTICATED');
});

test('invalid token → UNAUTHENTICATED', async () => {
  const { r } = await call('/api/clients/1', 'tampered');
  assert.equal(errCode(r), 'UNAUTHENTICATED');
});

test('disabled user → UNAUTHENTICATED (STD-AUTH-06)', async () => {
  const { r } = await call('/api/clients/1', 'disabled');
  assert.equal(errCode(r), 'UNAUTHENTICATED');
});

test('user with no CRM role → FORBIDDEN', async () => {
  const { r } = await call('/api/clients/1', 'norole');
  assert.equal(errCode(r), 'FORBIDDEN');
});

test('valid agent → req.user set from the token (STD-AUTH-07)', async () => {
  const { req, r } = await call('/api/clients/1', 'agent');
  assert.equal(r.err, undefined);
  assert.deepEqual(req.user, { userId: 'agent-1', role: 'Agent', isRootAdmin: false, username: 'agent1' });
});

test('RootAdmin group is treated as Admin', async () => {
  const { req } = await call('/api/users', 'root');
  assert.equal(req.user.role, 'Admin');
  assert.equal(req.user.isRootAdmin, true);
});

test('service token on a non-internal route → FORBIDDEN (STD-AUTH-09)', async () => {
  const { r } = await call('/api/clients/1', 'service');
  assert.equal(errCode(r), 'FORBIDDEN');
});

test('service token on an allowed route passes, with :param matching', async () => {
  const a = await call('/api/clients', 'service', 'POST');
  assert.equal(a.r.err, undefined);
  assert.equal(a.req.caller.type, 'service');
  const b = await call('/api/users/abc-123', 'service', 'GET');
  assert.equal(b.r.err, undefined);
  const c = await call('/api/clients', 'service', 'GET'); // wrong method
  assert.equal(errCode(c.r), 'FORBIDDEN');
});

test('/health skips auth', async () => {
  const { r } = await call('/health', null);
  assert.equal(r.err, undefined);
});

test('requireRole allows the right role and blocks others', async () => {
  const ok = await run(requireRole('Admin'), { user: { role: 'Admin' } }, createRes());
  assert.equal(ok.err, undefined);
  const no = await run(requireRole('Admin'), { user: { role: 'Agent' } }, createRes());
  assert.equal(errCode(no), 'FORBIDDEN');
  const svc = await run(requireRole('Admin'), { user: null, caller: { type: 'service' } }, createRes());
  assert.equal(errCode(svc), 'FORBIDDEN');
});

test('requireService blocks users', async () => {
  const no = await run(requireService(), { caller: { type: 'user' } }, createRes());
  assert.equal(errCode(no), 'FORBIDDEN');
});

test('active-status results are cached', async () => {
  let calls = 0;
  const m = authenticate({ verifier, serviceClientIds: [], checkActive: async () => { calls += 1; return true; } });
  const req = () => createReq({ path: '/x', headers: { Authorization: 'Bearer agent' } });
  await run(m, req(), createRes());
  await run(m, req(), createRes());
  assert.equal(calls, 1);
});
