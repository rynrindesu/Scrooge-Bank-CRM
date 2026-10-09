'use strict';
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
