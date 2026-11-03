'use strict';
/**
 * Creates the load-test agents and admins: a Cognito user with MFA enrolled, and the matching
 * users.user row, whose user_id is the Cognito sub. Safe to re-run: finished users are skipped.
 * Passwords and TOTP secrets are kept only in tests/load/.local/users.json, which git ignores.
 *
 * Needs crm-cognito-dev deployed with EnableLoadTestLogin=true.
 */
const crypto = require('node:crypto');
const {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminAddUserToGroupCommand,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AssociateSoftwareTokenCommand,
  VerifySoftwareTokenCommand,
} = require('@aws-sdk/client-cognito-identity-provider');
const { REGION, stackExport, runSql, inPool, totp, readUsers, writeLocal } = require('./aws-tools');
const { WORKLOAD, userSql } = require('./seed-sql');

const cognito = new CognitoIdentityProviderClient({ region: REGION });

function plannedUsers() {
  const users = [];
  for (let n = 1; n <= WORKLOAD.agents; n += 1) users.push({ number: n, role: 'Agent', username: `loadtest-agent-${n}` });
  for (let n = 1; n <= WORKLOAD.admins; n += 1) users.push({ number: n, role: 'Admin', username: `loadtest-admin-${n}` });
  return users.map((user) => ({ ...user, email: `${user.username}@example.invalid` }));
}

async function ensureCognitoUser(ids, user, password) {
  const base = { UserPoolId: ids.poolId, Username: user.username };
  try {
    return (await cognito.send(new AdminGetUserCommand(base))).UserAttributes.find((a) => a.Name === 'sub').Value;
  } catch (error) {
    if (error.name !== 'UserNotFoundException') throw error;
  }
  const created = await cognito.send(new AdminCreateUserCommand({
    ...base,
    MessageAction: 'SUPPRESS',
    UserAttributes: [{ Name: 'email', Value: user.email }, { Name: 'email_verified', Value: 'true' }],
  }));
  await cognito.send(new AdminSetUserPasswordCommand({ ...base, Password: password, Permanent: true }));
  await cognito.send(new AdminAddUserToGroupCommand({ ...base, GroupName: user.role }));
  return created.User.Attributes.find((a) => a.Name === 'sub').Value;
}

async function enrolMfa(ids, user, password) {
  const start = await cognito.send(new AdminInitiateAuthCommand({
    UserPoolId: ids.poolId,
    ClientId: ids.clientId,
    AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: user.username, PASSWORD: password },
  }));
  if (start.ChallengeName !== 'MFA_SETUP') throw new Error(`${user.username}: expected MFA_SETUP, got ${start.ChallengeName}`);
  const association = await cognito.send(new AssociateSoftwareTokenCommand({ Session: start.Session }));
  const verified = await cognito.send(new VerifySoftwareTokenCommand({
    Session: association.Session,
    UserCode: totp(association.SecretCode),
    FriendlyDeviceName: 'load-test',
  }));
  await cognito.send(new AdminRespondToAuthChallengeCommand({
    UserPoolId: ids.poolId,
    ClientId: ids.clientId,
    ChallengeName: 'MFA_SETUP',
    Session: verified.Session,
    ChallengeResponses: { USERNAME: user.username },
  }));
  return association.SecretCode;
}

async function main() {
  const ids = {
    poolId: await stackExport('crm-security-UserPoolId'),
    clientId: await stackExport('crm-security-FrontendClientId'),
  };
  const saved = readUsers();
  const save = () => writeLocal('users.json', JSON.stringify(saved, null, 1));
  let done = 0;
  // Saved after every step, so a failed run can resume without losing a user's password or secret.
  await inPool(plannedUsers(), 4, async (user) => {
    const entry = saved[user.username] ||= {
      ...user,
      password: `Lt1!${crypto.randomBytes(18).toString('base64url')}`,
    };
    save();
    entry.userId ||= await ensureCognitoUser(ids, user, entry.password);
    save();
    if (!entry.totpSecret) {
      entry.totpSecret = await enrolMfa(ids, user, entry.password);
      save();
    }
    if (!entry.rowWritten) {
      await runSql('users', userSql({ userId: entry.userId, username: user.username, email: user.email, role: user.role, number: user.number }));
      entry.rowWritten = true;
      save();
    }
    done += 1;
    if (done % 10 === 0) process.stdout.write(`${done} users ready\n`);
  });
  process.stdout.write(`Done: ${done} users. Credentials are in tests/load/.local/users.json.\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
});
