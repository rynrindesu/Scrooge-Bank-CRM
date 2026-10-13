'use strict';

const AGENT_A = '11111111-1111-4111-8111-111111111111';
const AGENT_B = '22222222-2222-4222-8222-222222222222';
const claims = {
  agentA: { sub: AGENT_A, client_id: 'web', 'cognito:groups': ['Agent'] },
  agentB: { sub: AGENT_B, client_id: 'web', 'cognito:groups': ['Agent'] },
  disabled: { sub: '33333333-3333-4333-8333-333333333333', client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: AGENT_A, client_id: 'web', 'cognito:groups': ['Admin'] },
  service: { client_id: 'test-internal', scope: 'crm/internal' }
};

const auth = {
  verifier: { verify: async token => {
    if (!claims[token]) throw new Error('Invalid test token');
    return claims[token];
  } },
  checkActive: async id => id !== claims.disabled.sub
};

async function serve(t, app) {
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', error => error ? reject(error) : resolve(listener));
    listener.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (path, token = 'agentA', method = 'GET', { body, headers = {} } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
}

module.exports = { AGENT_A, AGENT_B, auth, serve };
