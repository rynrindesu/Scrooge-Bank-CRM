'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createAudit} = require('../src/audit');
const actor = {userId:'11111111-1111-4111-8111-111111111111',role:'Admin',isRootAdmin:false};
const row = {log_id:'22222222-2222-4222-8222-222222222222',timestamp:'2026-10-09T14:00:00.123456Z',
  crud_action:'Update',entity_id:'agent',agent_id:actor.userId,attribute_name:'firstName',before_value:'Old',after_value:'New'};
function fixture(rows=[row]) {
  const calls=[],events=[];
  const db={withTransaction:fn=>fn(db),query:async(sql,args)=>{calls.push({sql,args});return {rows};},writeAudit:async(tx,event)=>events.push(event)};
  return {audit:createAudit(db),calls,events};
}
test('unprivileged callers and invalid filters never read audit data',async()=>{
  for(const user of [null,{userId:actor.userId,role:'Agent'},{role:'Admin'}]) {
    const f=fixture();await assert.rejects(f.audit.list(user),{code:'FORBIDDEN'});assert.equal(f.calls.length,0);
  }
  for(const filters of [{pageSize:'101'},{pageSize:'0'},{cursor:'bad'},{cursor:Buffer.from('{"at":"2026-02-30T00:00:00Z","id":"x"}').toString('base64url')},
    {action:'DROP TABLE audit_log'},{from:'2026-02-30T00:00:00Z'},{from:'2026-10-09'},{from:'2026-10-10T00:00:00Z',to:'2026-10-09T00:00:00Z'},
    {actorId:['one','two']},{isRootAdmin:'true'}]) {
    const f=fixture();await assert.rejects(f.audit.list(actor,filters),{code:'VALIDATION_FAILED'});assert.equal(f.calls.length,0);
  }
});
test('filters remain parameterized and cannot replace the Admin visibility boundary',async()=>{
  const f=fixture();await f.audit.list(actor,{actorId:"' OR true --",targetId:'target',action:'Update'});
  const {sql,args}=f.calls[0];
  assert.match(sql,/\(a.agent_id=\$1 OR a.entity_id=\$1 OR author.role='Agent' OR target.role='Agent'\) AND/);
  assert.equal(sql.includes("' OR true --"),false);assert.ok(args.includes("' OR true --"));
  assert.equal(args[0],actor.userId);
});
test('cursor preserves microsecond ordering and the lookahead row is not disclosed',async()=>{
  const f=fixture([row,{...row,log_id:'33333333-3333-4333-8333-333333333333'}]);
  const result=await f.audit.list(actor,{pageSize:'1'});
  assert.equal(result.items.length,1);assert.equal(result.items[0].beforeValue,'Old');
  const cursor=JSON.parse(Buffer.from(result.nextCursor,'base64url').toString());
  assert.deepEqual(cursor,{at:row.timestamp,id:row.log_id});
  assert.deepEqual(f.events[0],{crudAction:'Read',entityId:'audit:list',agentId:actor.userId,afterValue:{event:'AUDIT_VIEWED',recordsReturned:1}});
  const next=fixture([]);await next.audit.list(actor,{pageSize:'1',cursor:result.nextCursor});
  assert.ok(next.calls[0].args.includes(row.timestamp));assert.match(next.calls[0].sql,/\(a.date_time,a.log_id\)</);
  assert.equal((await fixture([]).audit.list(actor)).nextCursor,null);
});
