'use strict';
<<<<<<< HEAD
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
function replayWindow(start,end,now=Date.now()) {
  const from=Date.parse(start),to=Date.parse(end);
  if (![start,end].every(x=>typeof x==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(x)) ||
      !Number.isFinite(from) || !Number.isFinite(to) || from >= to || to-from > 24*60*60*1000 ||
      from < now-90*24*60*60*1000 || to > now-5*60*1000)
    throw new Error('Replay requires explicit timezone timestamps, start < end, at most 24 hours, within 90 days and ending at least 5 minutes ago');
  return {start:new Date(from),end:new Date(to)};
}
function createImporter(db,config,_users,options={}) {
  const { CloudTrailClient,LookupEventsCommand } = require('@aws-sdk/client-cloudtrail');
  const client=options.client || new CloudTrailClient({region:config.region,maxAttempts:3});
  const now=options.now || Date.now;
  const pause=options.pause || (ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  return async function importEvents(replay) {
    const window=replay ? replayWindow(replay.start,replay.end,now()) : null;
    return db.withTransaction(async tx => {
      if (!(await tx.query('SELECT pg_try_advisory_xact_lock(301003) AS acquired')).rows[0].acquired)
        return {busy:true,imported:0};
      let start,end;
      if (window) ({start,end}=window);
      else {
        const cursor=(await tx.query("SELECT through_time FROM audit_import_cursor WHERE cursor_id='cognito' FOR UPDATE")).rows[0];
        const previous=new Date(cursor.through_time);
        end=new Date(Math.min(now()-5*60*1000,previous.getTime()+10*60*1000));
        if (end <= previous) return {imported:0};
        start=new Date(previous.getTime()-20*60*1000);
      }
      let token,imported=0,pages=0;
      do {
        // Bound both scheduled work and explicit replay. Rollback leaves cursor/dedupe intact.
        if (++pages > 200) throw new Error('CloudTrail page limit reached; replay a smaller window');
        const page=await client.send(new LookupEventsCommand({
          LookupAttributes:[{AttributeKey:'EventSource',AttributeValue:'cognito-idp.amazonaws.com'}],
          StartTime:start,EndTime:end,MaxResults:50,...(token && {NextToken:token})}));
        for (const item of page.Events || []) {
          let raw; try {raw=JSON.parse(item.CloudTrailEvent);} catch {continue;}
          const e=normalized(raw,config);
          if (!e || Date.parse(e.at)<start.getTime() || Date.parse(e.at)>end.getTime()) continue;
          const user=e.sub ? (await tx.query('SELECT * FROM "user" WHERE user_id=$1',[e.sub])).rows[0] : null;
          if (e.scope === 'missing' && !user) continue;
          if (!(await tx.query('INSERT INTO audit_import_event(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id',[e.id])).rowCount) continue;
          // An administrative API's target sub does not identify the administrator.
          const administrative=e.name.startsWith('Admin');
          const actorId=administrative ? 'unknown:aws-actor' : e.sub || 'unknown:cognito';
          const attribution=administrative ? 'AwsActorNotMapped' : e.subjectConflict ? 'ConflictingSubjectMetadata' :
            user ? 'LocalUser' : e.sub ? 'UnmappedCognitoSubject' : 'SubjectUnavailable';
          await tx.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id,after_value,date_time)
            VALUES('Create',$1,$2,$3,$4)`,[e.sub || `auth:${e.id}`,actorId,JSON.stringify({
              event:'COGNITO_AUTH_EVENT',operation:e.name,result:e.result,evidence:e.evidence,attribution,
              sourceEventId:e.id,normalizerVersion:2,...(window && {replayed:true}),
              ...(e.httpStatus && {httpStatus:e.httpStatus}),...(e.errorName && {errorName:e.errorName}),...(e.flow && {flow:e.flow})}),e.at]);
          if (e.credentialChanged && user) {
            // Historical evidence advances only an event-time authentication cutoff.
            // Never queue a global sign-out now: it would revoke sessions created later.
            // auth_time also prevents an older refresh token evading this cutoff via a new iat.
            await tx.query(`UPDATE "user" SET credentials_valid_after=GREATEST(credentials_valid_after,$2)
              WHERE user_id=$1`,[user.user_id,Math.floor(Date.parse(e.at)/1000)]);
          }
          imported++;
        }
        token=page.NextToken;
        if (token) await pause(600);
      } while (token);
      if (!window) await tx.query("UPDATE audit_import_cursor SET through_time=$1,updated_at=now() WHERE cursor_id='cognito'",[end]);
      return {imported,pages,start:start.toISOString(),end:end.toISOString(),replay:!!window};
    });
  };
}
module.exports={normalized,createImporter,replayWindow};
=======
const { isUUID } = { isUUID: x => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x) };
const AUTH_EVENTS = new Set(['CognitoAuthentication','login_POST','login_continue_POST','mfa_totp_POST',
  'Token_POST','Beta_Token_POST','InitiateAuth','AdminInitiateAuth','RespondToAuthChallenge',
  'AdminRespondToAuthChallenge','ChangePassword','ConfirmForgotPassword','ForgotPassword',
  'forgotPassword_POST','GlobalSignOut','AdminUserGlobalSignOut']);
function belongs(event,config) {
  if (event.eventSource !== 'cognito-idp.amazonaws.com' || !AUTH_EVENTS.has(event.eventName)) return false;
  // Match only the configured pool/client/domain in known metadata containers.
  const identifiers = new Set([config.poolId,config.clientId,new URL(config.domain).hostname]);
  function contains(value) {
    if (typeof value === 'string') return identifiers.has(value) || value.endsWith(`:userpool/${config.poolId}`);
    if (Array.isArray(value)) return value.some(contains);
    return value && typeof value === 'object' && Object.values(value).some(contains);
  }
  return [event.requestParameters,event.additionalEventData,event.resources].some(contains);
}
function normalized(event,config) {
  if (!belongs(event,config) || !isUUID(event.eventID) || !Number.isFinite(Date.parse(event.eventTime))) return null;
  const data = event.additionalEventData || {};
  const sub = [data.sub,data.UserSub,data.userSub,event.userIdentity?.principalId].find(isUUID);
  return { id:event.eventID, at:event.eventTime, sub:sub || null, name:event.eventName,
    result:event.errorCode ? 'Failure' : 'Observed',
    errorName:typeof event.errorCode === 'string' ? event.errorCode.slice(0,100) : undefined,
    credentialChanged:!event.errorCode && ['ChangePassword','ConfirmForgotPassword'].includes(event.eventName) };
}
function createImporter(db,config,users) {
  const { CloudTrailClient,LookupEventsCommand } = require('@aws-sdk/client-cloudtrail');
  const client = new CloudTrailClient({region:config.region,maxAttempts:3});
  return async function importEvents() {
    await db.withTransaction(async tx => {
      if (!(await tx.query('SELECT pg_try_advisory_xact_lock(301003) AS acquired')).rows[0].acquired) return;
      const cursor = (await tx.query("SELECT through_time FROM audit_import_cursor WHERE cursor_id='cognito' FOR UPDATE")).rows[0];
      const previous = new Date(cursor.through_time);
      const end = new Date(Math.min(Date.now()-5*60*1000,previous.getTime()+10*60*1000));
      if (end <= previous) return;
      const start = new Date(previous.getTime()-20*60*1000); // overlap; event IDs deduplicate delivery
      let token;
      do {
        const page = await client.send(new LookupEventsCommand({
          LookupAttributes:[{AttributeKey:'EventSource',AttributeValue:'cognito-idp.amazonaws.com'}],
          StartTime:start,EndTime:end,MaxResults:50,...(token && {NextToken:token}) }));
        for (const item of page.Events || []) {
          let raw; try { raw = JSON.parse(item.CloudTrailEvent); } catch { continue; }
          const e = normalized(raw,config); if (!e) continue;
          if (!(await tx.query('INSERT INTO audit_import_event(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id',[e.id])).rowCount) continue;
          const user = e.sub ? (await tx.query('SELECT * FROM "user" WHERE user_id=$1',[e.sub])).rows[0] : null;
          await tx.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id,after_value,date_time)
            VALUES('Create',$1,$2,$3,$4)`,[user?.user_id || `auth:${e.id}`,user?.user_id || 'system:cognito',
              JSON.stringify({event:'COGNITO_AUTH_EVENT',operation:e.name,result:e.result,sourceEventId:e.id,...(e.errorName && {errorName:e.errorName})}),e.at]);
          // Also catch changes made directly in Cognito's UI, outside our HTTP routes.
          if (e.credentialChanged && user && Number(user.tokens_valid_after) < Math.floor(Date.parse(e.at)/1000)) await users.revoke(tx,user.user_id,user.user_id,'CREDENTIAL_CHANGE_OBSERVED');
        }
        token = page.NextToken;
        if (token) await new Promise(resolve => setTimeout(resolve,600)); // regional LookupEvents limit
      } while (token);
      await tx.query("UPDATE audit_import_cursor SET through_time=$1,updated_at=now() WHERE cursor_id='cognito'",[end]);
    });
  };
}
module.exports = { normalized,createImporter };
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
