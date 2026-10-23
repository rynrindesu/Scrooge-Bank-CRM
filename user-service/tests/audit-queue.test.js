'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAuditQueue}=require('../src/audit-queue');
const {createImporter}=require('../src/cloudtrail');
const config={auditQueueUrl:'queue',poolId:'ap-southeast-1_test',clientId:'web',
  domain:'https://crm.auth.ap-southeast-1.amazoncognito.com',region:'ap-southeast-1'};
const raw={eventID:'11111111-1111-4111-8111-111111111111',eventTime:'2026-10-19T12:00:00Z',
  eventName:'ChangePassword',eventType:'AwsApiCall',eventSource:'cognito-idp.amazonaws.com',
  additionalEventData:{userPoolId:config.poolId,sub:'22222222-2222-4222-8222-222222222222',responseParameters:{status:200}}};
function fixture({empty=false,failAudit=false,failDelete=false,event=raw}={}) {
  const commands=[],operations=[],state={seen:new Set(),audits:[],cursor:'2026-10-18T00:00:00Z',
    cutoff:Date.parse('2026-10-19T13:00:00Z')/1000};
  const tx={query:async(sql,p=[])=>{
    operations.push(sql);
    if (sql.includes('pg_try_advisory')) return {rows:[{acquired:true}]};
    if (sql.startsWith('SELECT through_time')) return {rows:[{through_time:state.cursor}]};
    if (sql.startsWith('UPDATE audit_import_cursor')) {state.cursor=p[0];return {rowCount:1};}
    if (sql.startsWith('SELECT *')) return {rows:[{user_id:p[0]}]};
    if (sql.startsWith('INSERT INTO audit_import_event')) {
      if (state.seen.has(p[0])) return {rowCount:0};state.seen.add(p[0]);return {rowCount:1};
    }
    if (sql.startsWith('INSERT INTO audit_log')) {
      if (failAudit) throw new Error('write failed');state.audits.push(p);return {rowCount:1};
    }
    if (sql.startsWith('UPDATE "user"')) {state.cutoff=Math.max(state.cutoff,p[1]);return {rowCount:1};}
    throw new Error('Unexpected SQL');
  }};
  const db={logger:{warn:()=>{}},withTransaction:async fn=>{
    const before={seen:new Set(state.seen),audits:[...state.audits],cutoff:state.cutoff,cursor:state.cursor};
    try {const result=await fn(tx);operations.push('COMMIT');return result;}
    catch(e) {Object.assign(state,before);throw e;}
  }};
  const queue=createAuditQueue(db,config,{client:{send:async cmd=>{
    commands.push(cmd.constructor.name);operations.push(cmd.constructor.name);
    if (cmd.constructor.name==='ReceiveMessageCommand') return empty?{}:
      {Messages:[{Body:JSON.stringify({version:1,event}),ReceiptHandle:'receipt'}]};
    if (failDelete) throw new Error('delete failed');return {};
  }}});
  return {queue,state,commands,operations,db};
}
test('empty authentication queue causes no database connection',async()=>{
  const f=fixture({empty:true});await f.queue();assert.equal(f.state.audits.length,0);
  assert.deepEqual(f.operations,['ReceiveMessageCommand']);
});
test('new event commits before ack; duplicate and historical import share deduplication',async()=>{
  const f=fixture();await f.queue();await f.queue();assert.equal(f.state.audits.length,1);
  assert.ok(f.operations.indexOf('COMMIT')<f.operations.indexOf('DeleteMessageCommand'));
  const importer=createImporter(f.db,config,null,{now:()=>Date.parse('2026-10-20T00:00:00Z'),
    client:{send:async()=>({Events:[{CloudTrailEvent:JSON.stringify(raw)}]})}});
  assert.equal((await importer({start:'2026-10-19T11:00:00Z',end:'2026-10-19T14:00:00Z'})).imported,0);
  assert.equal(f.state.audits.length,1);assert.equal(f.state.cutoff,Date.parse('2026-10-19T13:00:00Z')/1000);
});
test('transaction failure rolls back dedupe and does not acknowledge',async()=>{
  const f=fixture({failAudit:true});await f.queue();assert.equal(f.state.seen.size,0);
  assert.ok(!f.commands.includes('DeleteMessageCommand'));
});
test('failed deletion retries safely after a committed write',async()=>{
  const f=fixture({failDelete:true});await f.queue();await f.queue();assert.equal(f.state.audits.length,1);
});
test('foreign and unrelated events do not reach database transactions',async()=>{
  for (const event of [null,{...raw,eventName:'DescribeUserPool'},
    {...raw,additionalEventData:{userPoolId:'foreign'}}]) {
    const f=fixture({event});await f.queue();assert.deepEqual(f.operations,['ReceiveMessageCommand']);
  }
});
test('daily maintenance recovers an event missed by the queue across a two-day history backlog',async()=>{
  const {createWorker}=require('../src/worker');
  const f=fixture(),now=Date.parse('2026-10-20T00:00:00Z');
  let lookups=0;
  const importer=createImporter(f.db,config,null,{now:()=>now,client:{send:async cmd=>{
    lookups++;
    return {Events:Date.parse(raw.eventTime)>=cmd.input.StartTime && Date.parse(raw.eventTime)<=cmd.input.EndTime ?
      [{CloudTrailEvent:JSON.stringify(raw)}]:[]};
  }}});
  const pending=['maintenance'];
  const worker=createWorker({db:{query:async()=>{},logger:{warn:()=>{}}},
    jobs:{drain:async()=>0},identityQueue:{drain:async()=>{}},recoveryAudit:async()=>{},auditQueue:async()=>{},
    maintenanceQueue:{drain:async run=>{if(pending.length){const next=await run(pending.shift());if(next)pending.push(next);}}},
    importer,now:()=>now});
  for (let tick=0;tick<60 && pending.length;tick++) await worker.tick();
  assert.equal(pending.length,0);assert.ok(lookups>144,'actual cursor advances beyond a full day');
  assert.equal(new Date(f.state.cursor).getTime(),now-300000);assert.equal(f.state.audits.length,1);
  await f.queue();assert.equal(f.state.audits.length,1,'late live delivery remains deduplicated');
});
