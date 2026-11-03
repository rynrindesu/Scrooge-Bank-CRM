'use strict';
/**
 * Signs in every load-test user, answering MFA, and writes the JMeter data files. Access tokens last
 * 15 minutes, so run this just before each test. The files are in tests/load/.local/, which git ignores.
 * Tokens are never printed.
 */
const {
  CognitoIdentityProviderClient,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
} = require('@aws-sdk/client-cognito-identity-provider');
const { REGION, stackExport, inPool, sleep, totp, readUsers, writeLocal } = require('./aws-tools');
const { WORKLOAD, clientId, agentClientRange } = require('./seed-sql');

const cognito = new CognitoIdentityProviderClient({ region: REGION });

async function signIn(ids, user) {
  const start = await cognito.send(new AdminInitiateAuthCommand({
    UserPoolId: ids.poolId,
    ClientId: ids.clientId,
    AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: user.username, PASSWORD: user.password },
  }));
  if (start.ChallengeName !== 'SOFTWARE_TOKEN_MFA') throw new Error(`${user.username}: expected MFA, got ${start.ChallengeName}`);
  for (let attempt = 1; ; attempt += 1) {
    try {
      const done = await cognito.send(new AdminRespondToAuthChallengeCommand({
        UserPoolId: ids.poolId,
        ClientId: ids.clientId,
        ChallengeName: 'SOFTWARE_TOKEN_MFA',
        Session: start.Session,
        ChallengeResponses: { USERNAME: user.username, SOFTWARE_TOKEN_MFA_CODE: totp(user.totpSecret) },
      }));
      return done.AuthenticationResult.AccessToken;
    } catch (error) {
      // Cognito refuses a code it has already seen, so wait for the next 30-second window.
      if (error.name !== 'CodeMismatchException' || attempt >= 2) throw error;
      await sleep(30000 - (Date.now() % 30000) + 1000);
    }
  }
}

async function main() {
  const ids = {
    poolId: await stackExport('crm-security-UserPoolId'),
    clientId: await stackExport('crm-security-FrontendClientId'),
  };
  const users = Object.values(readUsers()).filter((user) => user.rowWritten);
  if (users.length < WORKLOAD.agents + WORKLOAD.admins) throw new Error('Not all users are ready. Run seed-users.js first.');

  const tokens = new Map();
  await inPool(users, 8, async (user) => {
    tokens.set(user.username, await signIn(ids, user));
  });

  const agentRows = ['token,agentId,clientId1,clientId2,clientId3'];
  for (let n = 1; n <= WORKLOAD.agents; n += 1) {
    const username = `loadtest-agent-${n}`;
    const { first } = agentClientRange(n);
    const picks = [first, first + 33, first + 66].map(clientId);
    agentRows.push([tokens.get(username), users.find((u) => u.username === username).userId, ...picks].join(','));
  }
  writeLocal('agents.csv', `${agentRows.join('\n')}\n`);

  const adminRows = ['token,clientId'];
  for (let n = 1; n <= WORKLOAD.admins; n += 1) adminRows.push([tokens.get(`loadtest-admin-${n}`), clientId(n * 500)].join(','));
  writeLocal('admins.csv', `${adminRows.join('\n')}\n`);

  // For the ZAP API scan: agent 1, reading one of their own clients.
  const zapAgent = users.find((u) => u.username === 'loadtest-agent-1');
  writeLocal('zap.env', [
    `ZAP_AUTH_HEADER_VALUE=Bearer ${tokens.get('loadtest-agent-1')}`,
    'ZAP_AUTH_HEADER=Authorization',
    `CLIENT_ID=${clientId(1)}`,
    `AGENT_ID=${zapAgent.userId}`,
    '',
  ].join('\n'));
  process.stdout.write(`Signed in ${tokens.size} users. Tokens last 15 minutes.\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
});
