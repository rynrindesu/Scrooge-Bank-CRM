'use strict';
const isUUID = x => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
// Exact, case-sensitive names: classic hosted UI and managed login are different.
const AUTH_EVENTS = new Set([
  'CognitoAuthentication','Login_GET','Login_Error_POST','OAuth2_Authorize_GET','Beta_Authorize_GET',
  'OAuth2Response_GET','OAuth2Response_POST','SAML2Response_POST','Beta_SAML2Response_POST','Login_OIDC_SAML_POST',
  'Token_POST','Beta_Token_POST','ForgotPassword_GET','ForgotPassword_POST',
  'ConfirmForgotPassword_GET','ConfirmForgotPassword_POST','ResetPassword_GET','ResetPassword_POST',
  'Mfa_GET','Mfa_POST','MfaOption_GET','MfaOption_POST','MfaRegister_GET','MfaRegister_POST',
  'Logout','SAML2Logout_POST','Error_GET',
  'login_POST','login_continue_POST','forgotPassword_POST','selectChallenge_POST','mfa_back_POST',
  'mfa_options_POST','mfa_phone_register_POST','mfa_phone_verify_POST','mfa_phone_resendCode_POST',
  'mfa_totp_POST','verifyCode_POST','passkeys_add_POST','passkeys_add_GET','login_passkey_POST',
  'InitiateAuth','AdminInitiateAuth','RespondToAuthChallenge','AdminRespondToAuthChallenge',
  'ChangePassword','ConfirmForgotPassword','ForgotPassword','GlobalSignOut','AdminUserGlobalSignOut'
]);
const scalar = x => Array.isArray(x) && x.length === 1 ? x[0] : x;
function subject(event) {
  const d = event.additionalEventData || {};
  // Only documented subject fields; IAM principalId is an actor, not a Cognito sub.
  const values = [d.sub,d.UserSub,d.userSub,d.requestParameters?.sub,d.requestParameters?.UserSub]
    .map(scalar).filter(isUUID).map(x => x.toLowerCase());
  const distinct = [...new Set(values)];
  return {sub:distinct.length === 1 ? distinct[0] : null, conflict:distinct.length > 1};
}
function scope(event,config) {
  const d=event.additionalEventData || {}, p=event.requestParameters || {}, h=d.requestParameters || {};
  const pools=[p.userPoolId,p.UserPoolId,d.userPoolId];
  for (const resource of event.resources || []) {
    const arn=resource.ARN || resource.arn;
    if (typeof arn === 'string' && arn.includes(':userpool/')) pools.push(arn.split(':userpool/')[1]);
  }
  const clients=[p.clientId,p.ClientId,d.clientId,h.client_id];
  const domains=[d.userPoolDomain];
  let matched=false;
  for (const [values,expected] of [[pools,config.poolId],[clients,config.clientId],[domains,new URL(config.domain).hostname]]) {
    for (const v of values.map(scalar).filter(v=>v != null)) {
      if (v !== expected) return 'foreign'; // conflicting identifiers never widen scope
      matched=true;
    }
  }
  return matched ? 'explicit' : 'missing';
}
function normalized(event,config) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  if (event.eventSource !== 'cognito-idp.amazonaws.com' || !AUTH_EVENTS.has(event.eventName) ||
      !isUUID(event.eventID) || !Number.isFinite(Date.parse(event.eventTime))) return null;
  if (event.awsRegion && event.awsRegion !== config.region && config.region) return null;
  const identity=subject(event), membership=scope(event,config);
  // Access-token APIs can omit pool/client metadata. The importer must match their
  // subject to a local Cognito-backed user before accepting these candidates.
  const subjectScoped=event.eventType === 'AwsApiCall' &&
    ['ChangePassword','GlobalSignOut'].includes(event.eventName) && identity.sub;
  if (membership === 'foreign' || (membership === 'missing' && !subjectScoped)) return null;
  const rawStatus=scalar(event.additionalEventData?.responseParameters?.status);
  const status=/^[1-5][0-9]{2}$/.test(String(rawStatus)) ? Number(rawStatus) : null;
  const failure=Boolean(event.errorCode || event.errorMessage || (status >= 400) ||
    ['Login_Error_POST','Error_GET'].includes(event.eventName));
  const apiCredential=['ChangePassword','ConfirmForgotPassword'].includes(event.eventName) && event.eventType === 'AwsApiCall';
  // A redirect or an empty/redacted CloudTrail response is NOT proof of a password change.
  // Explicit HTTP 200 is positive evidence for these two documented empty-body APIs.
  const credentialChanged=!failure && apiCredential && status === 200;
  const tokenIssued=!failure && ['Token_POST','Beta_Token_POST'].includes(event.eventName) && status === 200;
  const errorName=typeof event.errorCode === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(event.errorCode) ? event.errorCode : undefined;
  const flow=['ResetPassword_GET','ResetPassword_POST'].includes(event.eventName) ? 'RequiredPasswordReplacement' :
    ['ForgotPassword','ForgotPassword_GET','ForgotPassword_POST','ConfirmForgotPassword','ConfirmForgotPassword_GET','ConfirmForgotPassword_POST','forgotPassword_POST'].includes(event.eventName) ? 'PasswordRecovery' :
    event.eventName === 'ChangePassword' ? 'PasswordChange' : undefined;
  return {id:event.eventID,at:event.eventTime,sub:identity.sub,name:event.eventName,
    scope:membership,subjectConflict:identity.conflict,result:failure ? 'Failure' : credentialChanged || tokenIssued ? 'Success' : 'Observed',
    evidence:failure ? 'FailureSignal' : credentialChanged ? 'CredentialApiHttp200' : tokenIssued ? 'TokenEndpointHttp200' : 'OutcomeUnconfirmed',
    ...(status && {httpStatus:status}),...(errorName && {errorName}),...(flow && {flow}),credentialChanged};
}
module.exports={normalized,AUTH_EVENTS};
