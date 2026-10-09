'use strict';
const { AppError } = require('@crm/shared');
function createIdentity(config) {
  const sdk = require('@aws-sdk/client-cognito-identity-provider');
  const { CognitoJwtVerifier } = require('aws-jwt-verify');
  const client = new sdk.CognitoIdentityProviderClient({ region: config.region, maxAttempts: 2 });
  const verifier = CognitoJwtVerifier.create({ userPoolId: config.poolId, clientId: config.clientId, tokenUse: 'access' });
  const send = (name, input) => client.send(new sdk[name](input));
  const base = username => ({ UserPoolId: config.poolId, Username: username });
  return {
    async provision(username, profile) {
      let user;
      try { user = await send('AdminGetUserCommand', base(username)); }
      catch (e) { if (e.name !== 'UserNotFoundException') throw e; }
      if (!user) {
        try {
          const created = await send('AdminCreateUserCommand', { ...base(username),
            DesiredDeliveryMediums: ['EMAIL'], UserAttributes: [
              { Name: 'email', Value: profile.email },
              // Trusted staff provisioning; emailed temporary password proves mailbox possession.
              { Name: 'email_verified', Value: 'true' }
            ] });
          user = { ...created.User, UserAttributes: created.User.Attributes };
        } catch (e) {
          if (e.name !== 'UsernameExistsException') throw e;
          user = await send('AdminGetUserCommand', base(username));
        }
      }
      const attrs = Object.fromEntries((user.UserAttributes || []).map(a => [a.Name,a.Value]));
      if (!attrs.sub || attrs.email?.toLowerCase() !== profile.email) throw new Error('ProvisioningIdentityMismatch');
      await send('AdminAddUserToGroupCommand', { ...base(username), GroupName: profile.isRootAdmin ? 'RootAdmin' : profile.role });
      return attrs.sub;
    },
<<<<<<< HEAD

    //functions
    disable: username => send('AdminDisableUserCommand', base(username)),
    signOut: username => send('AdminUserGlobalSignOutCommand', base(username)),
    get: accessToken => send('GetUserCommand', { AccessToken: accessToken }),
    authFactors: accessToken => send('GetUserAuthFactorsCommand', { AccessToken: accessToken }),
=======
    disable: username => send('AdminDisableUserCommand', base(username)),
    signOut: username => send('AdminUserGlobalSignOutCommand', base(username)),
    get: accessToken => send('GetUserCommand', { AccessToken: accessToken }),
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
    changePassword: (accessToken, previous, proposed) => send('ChangePasswordCommand', {
      AccessToken: accessToken, PreviousPassword: previous, ProposedPassword: proposed }),
    forgot: username => send('ForgotPasswordCommand', { ClientId: config.clientId, Username: username }),
    confirm: (username, code, newPassword) => send('ConfirmForgotPasswordCommand', {
      ClientId: config.clientId, Username: username, ConfirmationCode: code, Password: newPassword }),
    verify: token => verifier.verify(token),
    async tokens(parameters) {
      const result = await fetch(`${config.domain}/oauth2/token`, {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.clientId, ...parameters })
      });
      if (!result.ok) {
        if (result.status >= 500 || result.status === 429) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Authentication is temporarily unavailable');
        throw new AppError('UNAUTHENTICATED', 'Authentication could not be completed');
      }
      const body = await result.json();
      if (typeof body.access_token !== 'string') throw new AppError('DEPENDENCY_UNAVAILABLE');
      return body;
    }
  };
}
function identityError(err) {
  if (err instanceof AppError) return err;
  if (['NotAuthorizedException','UserNotFoundException'].includes(err.name))
    return new AppError('UNAUTHENTICATED', 'Authentication could not be completed');
  if (['CodeMismatchException','ExpiredCodeException','InvalidPasswordException','InvalidParameterException','PasswordHistoryPolicyViolationException'].includes(err.name))
    return new AppError('VALIDATION_FAILED', 'Check the code and password requirements');
  return new AppError('DEPENDENCY_UNAVAILABLE', 'Cognito is temporarily unavailable; retry later');
}
module.exports = { createIdentity, identityError };
