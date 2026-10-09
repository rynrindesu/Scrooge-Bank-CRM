'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalized}=require('../src/cloudtrail');
const cfg={poolId:'ap-southeast-1_test',clientId:'web',domain:'https://crm.auth.ap-southeast-1.amazoncognito.com'};
const event={eventSource:'cognito-idp.amazonaws.com',eventName:'CognitoAuthentication',
  eventID:'11111111-1111-4111-8111-111111111111',eventTime:'2026-10-09T04:00:00Z',
  additionalEventData:{userPoolId:cfg.poolId,sub:'22222222-2222-4222-8222-222222222222'},errorCode:'NotAuthorizedException',
  requestParameters:{password:'must-not-leak',code:'123456'}};
test('CloudTrail normalization captures failure and strips raw request data',()=>{
  const out=normalized(event,cfg);
  assert.equal(out.result,'Failure');assert.equal(out.sub,event.additionalEventData.sub);
  assert.equal(JSON.stringify(out).includes('must-not-leak'),false);assert.equal(JSON.stringify(out).includes('123456'),false);
});
test('events from another user pool and malformed event IDs are ignored',()=>{
  assert.equal(normalized({...event,additionalEventData:{userPoolId:'another-pool'}},cfg),null);
  assert.equal(normalized({...event,eventID:'bad'},cfg),null);
});
test('absence of error is recorded as observed, not proof of completed MFA',()=>{
  assert.equal(normalized({...event,errorCode:undefined},cfg).result,'Observed');
});
<<<<<<< HEAD

const fixtures=require('./fixtures/classic-cloudtrail.json');
const {createImporter,replayWindow}=require('../src/cloudtrail');
test('sanitized real classic hosted UI shapes are covered without claiming redirect success',()=>{
  for (const raw of fixtures) {
    const e=normalized(raw,cfg);assert.ok(e,raw.eventName);
    const failure=raw.eventName==='Login_Error_POST' || raw.errorCode || raw.errorMessage;
    assert.equal(e.result,failure?'Failure':raw.eventName==='Token_POST'?'Success':'Observed',raw.eventName);
    assert.equal(e.credentialChanged,false);
    assert.equal(JSON.stringify(e).includes('SYNTHETIC_PRIVATE_VALUE'),false);
  }
  const reset=normalized(fixtures.find(e=>e.eventName==='ResetPassword_POST'),cfg);
  assert.equal(reset.flow,'RequiredPasswordReplacement');assert.equal(reset.sub,null);
});
test('HTTP failures win; no error and empty API response do not prove a credential change',()=>{
  for(const name of ['ChangePassword','ConfirmForgotPassword']) {
    const raw={...event,eventType:'AwsApiCall',eventName:name,errorCode:undefined,responseElements:null};
    assert.equal(normalized(raw,cfg).credentialChanged,false);
    assert.equal(normalized({...raw,additionalEventData:{...raw.additionalEventData,responseParameters:{status:200}}},cfg).credentialChanged,true);
    assert.equal(normalized({...raw,additionalEventData:{...raw.additionalEventData,responseParameters:{status:400}}},cfg).result,'Failure');
  }
  const recovery=normalized({...event,eventName:'ConfirmForgotPassword_POST',errorCode:undefined},cfg);
  assert.equal(recovery.flow,'PasswordRecovery');assert.equal(recovery.result,'Observed');
});
test('attribution accepts specific singleton subject fields but never guesses from IAM or conflicting metadata',()=>{
  const raw={...event,errorCode:undefined,additionalEventData:{userPoolId:cfg.poolId,requestParameters:{sub:[event.additionalEventData.sub]}}};
  assert.equal(normalized(raw,cfg).sub,event.additionalEventData.sub);
  assert.equal(normalized({...raw,additionalEventData:{userPoolId:cfg.poolId},userIdentity:{principalId:event.additionalEventData.sub}},cfg).sub,null);
  assert.equal(normalized({...raw,additionalEventData:{...raw.additionalEventData,sub:event.eventID}},cfg).subjectConflict,true);
});
test('scope rejects foreign IDs, conflicting pools, nested bait and unrelated regions',()=>{
  assert.equal(normalized({...event,additionalEventData:{userPoolId:'foreign',clientId:cfg.clientId}},cfg),null);
  assert.equal(normalized({...event,additionalEventData:{arbitrary:{userPoolId:cfg.poolId}}},cfg),null);
  assert.equal(normalized({...event,awsRegion:'us-east-1'},{...cfg,region:'ap-southeast-1'}),null);
});
function importerFixture(raws,{failAudit=false,user=true,cutoff=0,pages=1}={}) {
  const state={seen:new Set(),audits:[],cutoff,cursor:'2026-10-09T03:50:00Z'},queries=[];
  let calls=0;
  const tx={query:async(sql,p=[])=>{
    queries.push(sql);
    if(sql.includes('pg_try_advisory'))return {rows:[{acquired:true}]};
    if(sql.startsWith('SELECT through_time'))return {rows:[{through_time:state.cursor}]};
    if(sql.startsWith('SELECT * FROM "user"'))return {rows:user?[{user_id:p[0]}]:[]};
    if(sql.startsWith('INSERT INTO audit_import_event')){
      if(state.seen.has(p[0]))return {rowCount:0};state.seen.add(p[0]);return {rowCount:1};
    }
    if(sql.startsWith('INSERT INTO audit_log')){if(failAudit)throw new Error('audit failed');state.audits.push(p);return {rowCount:1};}
    if(sql.startsWith('UPDATE "user"')){state.cutoff=Math.max(state.cutoff,p[1]);return {rowCount:1};}
    if(sql.startsWith('UPDATE audit_import_cursor'))state.cursor=p[0];
    return {rows:[],rowCount:1};
  }};
  const db={withTransaction:async fn=>{
    const before={seen:new Set(state.seen),audits:[...state.audits],cutoff:state.cutoff,cursor:state.cursor};
    try{return await fn(tx);}catch(e){Object.assign(state,before);throw e;}
  }};
  const client={send:async()=>({Events:raws.map(e=>({CloudTrailEvent:JSON.stringify(e)})),...(++calls<pages?{NextToken:'page'}:{})})};
  const importer=createImporter(db,cfg,{revoke:()=>{throw new Error('must not globally revoke');}},
    {client,now:()=>Date.parse('2026-10-10T00:00:00Z'),pause:async()=>{}});
  return {state,queries,importer};
}
const replay={start:'2026-10-09T03:00:00Z',end:'2026-10-09T05:00:00Z'};
const confirmed={...event,eventName:'ChangePassword',eventType:'AwsApiCall',errorCode:undefined,
  additionalEventData:{...event.additionalEventData,responseParameters:{status:200}}};
test('replay and normal import deduplicate transactionally without moving replay cursor or creating sign-out jobs',async()=>{
  const f=importerFixture([confirmed]);
  assert.equal((await f.importer(replay)).imported,1);
  assert.equal((await f.importer(replay)).imported,0);
  assert.equal(f.state.cursor,'2026-10-09T03:50:00Z');
  assert.equal(f.state.cutoff,Date.parse(confirmed.eventTime)/1000);
  assert.equal((await f.importer()).imported,0);
  assert.equal(f.state.audits.length,1);
  assert.ok(!f.queries.some(q=>q.includes('identity_job')));
});
test('out-of-order credential replay never lowers newer cutoff and audit failure rolls dedupe back',async()=>{
  const f=importerFixture([confirmed],{cutoff:Date.parse('2026-10-09T06:00:00Z')/1000});
  await f.importer(replay);assert.equal(f.state.cutoff,Date.parse('2026-10-09T06:00:00Z')/1000);
  const broken=importerFixture([confirmed],{failAudit:true});
  await assert.rejects(broken.importer(replay),/audit failed/);
  assert.equal(broken.state.seen.size,0);assert.equal(broken.state.cutoff,0);
});
test('subject-only access-token events require a local user; missing subjects stay unknown',async()=>{
  const raw={...confirmed,additionalEventData:{sub:confirmed.additionalEventData.sub,responseParameters:{status:200}}};
  const unknown=importerFixture([raw],{user:false});assert.equal((await unknown.importer(replay)).imported,0);
  const known=importerFixture([raw]);assert.equal((await known.importer(replay)).imported,1);
  const missing=importerFixture([{...event,additionalEventData:{userPoolId:cfg.poolId}}]);await missing.importer(replay);
  assert.equal(missing.state.audits[0][1],'unknown:cognito');
  const admin=importerFixture([{...event,eventName:'AdminUserGlobalSignOut'}]);await admin.importer(replay);
  assert.equal(admin.state.audits[0][1],'unknown:aws-actor');
});
test('replay requires bounded explicit history timestamps and pagination is deduplicated',async()=>{
  const now=Date.parse('2026-10-10T00:00:00Z');
  for(const [start,end] of [[undefined,undefined],['2026-10-09','2026-10-10'],[replay.end,replay.start],['2026-10-01T00:00:00Z',replay.end],['2026-01-01T00:00:00Z','2026-01-01T01:00:00Z'],[replay.start,'2026-10-10T00:00:00Z']])
    assert.throws(()=>replayWindow(start,end,now),/Replay requires/);
  const f=importerFixture([event],{pages:2});assert.equal((await f.importer(replay)).imported,1);
});
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
