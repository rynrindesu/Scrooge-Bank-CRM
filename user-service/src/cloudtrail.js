'use strict';
const {normalized}=require('./cloudtrail-event');
function replayWindow(start,end,now=Date.now()) {
  const from=Date.parse(start),to=Date.parse(end);
  if (![start,end].every(x=>typeof x==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(x)) ||
      !Number.isFinite(from) || !Number.isFinite(to) || from >= to || to-from > 24*60*60*1000 ||
      from < now-90*24*60*60*1000 || to > now-5*60*1000)
    throw new Error('Replay requires explicit timezone timestamps, start < end, at most 24 hours, within 90 days and ending at least 5 minutes ago');
  return {start:new Date(from),end:new Date(to)};
}
async function writeEvent(tx,e,{replayed=false}={}) {
  const user=e.sub ? (await tx.query('SELECT * FROM "user" WHERE user_id=$1',[e.sub])).rows[0] : null;
  if (e.scope === 'missing' && !user) return false;
  if (!(await tx.query('INSERT INTO audit_import_event(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id',[e.id])).rowCount) return false;
  // An administrative API's target sub does not identify the administrator.
  const administrative=e.name.startsWith('Admin');
  const actorId=administrative ? 'unknown:aws-actor' : e.sub || 'unknown:cognito';
  const attribution=administrative ? 'AwsActorNotMapped' : e.subjectConflict ? 'ConflictingSubjectMetadata' :
    user ? 'LocalUser' : e.sub ? 'UnmappedCognitoSubject' : 'SubjectUnavailable';
  await tx.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id,after_value,date_time)
    VALUES('Create',$1,$2,$3,$4)`,[e.sub || `auth:${e.id}`,actorId,JSON.stringify({
      event:'COGNITO_AUTH_EVENT',operation:e.name,result:e.result,evidence:e.evidence,attribution,
      sourceEventId:e.id,normalizerVersion:2,...(replayed && {replayed:true}),
      ...(e.httpStatus && {httpStatus:e.httpStatus}),...(e.errorName && {errorName:e.errorName}),...(e.flow && {flow:e.flow})}),e.at]);
  if (e.credentialChanged && user) {
    // Historical evidence advances only an event-time authentication cutoff.
    // Never queue a global sign-out now: it would revoke sessions created later.
    // auth_time also prevents an older refresh token evading this cutoff via a new iat.
    await tx.query(`UPDATE "user" SET credentials_valid_after=GREATEST(credentials_valid_after,$2)
      WHERE user_id=$1`,[user.user_id,Math.floor(Date.parse(e.at)/1000)]);
  }
  return true;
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
          if (await writeEvent(tx,e,{replayed:!!window})) imported++;
        }
        token=page.NextToken;
        if (token) await pause(600);
      } while (token);
      if (!window) await tx.query("UPDATE audit_import_cursor SET through_time=$1,updated_at=now() WHERE cursor_id='cognito'",[end]);
      return {imported,pages,start:start.toISOString(),end:end.toISOString(),replay:!!window};
    });
  };
}
module.exports={normalized,createImporter,replayWindow,writeEvent};
