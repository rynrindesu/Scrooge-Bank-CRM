'use strict';
// Explicit local integration check. All fixtures and audit reads are rolled back.
// Run from repo root: node --env-file=user-service/.env user-service/tests/audit.integration.js
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const shared = require('@crm/shared');
const {createAudit} = require('../src/audit');
async function main() {
  if (!['127.0.0.1','localhost'].includes(process.env.DB_HOST) || process.env.NODE_ENV === 'production')
    throw Error('This integration check is restricted to a local development database');
  const pool=await shared.getPool(),client=await pool.connect();
  try {
    await client.query('BEGIN');
    const [adminId,peerId,agentId,otherAgentId]=Array.from({length:4},()=>randomUUID());
    for(const [id,role,creator] of [[adminId,'Admin',null],[peerId,'Admin',null],[agentId,'Agent',adminId],[otherAgentId,'Agent',peerId]])
      await client.query(`INSERT INTO "user"(user_id,cognito_username,first_name,last_name,email,role,created_by)
        VALUES($1::uuid,$1::text,'Audit','Fixture',$2,$3,$4)`,[id,`${id}@example.invalid`,role,creator]);
    const stamp='2026-01-01T00:00:00.123456Z';
    const fixtures=[
      [peerId,peerId], // peer administrator's private activity
      [agentId,peerId], // Agent account action by another administrator
      [otherAgentId,peerId], // another manager's Agent is also visible
      ['users:list',agentId], // Agent activity with a non-user target
      [adminId,adminId], // own activity
      ['auth:unknown','unknown:cognito']
    ];
    const ids=[];
    for(const [target,actor] of fixtures) {
      const id=randomUUID();ids.push(id);
      await client.query(`INSERT INTO audit_log(log_id,crud_action,entity_id,agent_id,date_time)
        VALUES($1,'Read',$2,$3,$4)`,[id,target,actor,stamp]);
    }
    const db={query:(...args)=>client.query(...args),withTransaction:fn=>fn(client),writeAudit:shared.writeAudit};
    const audit=createAudit(db),actor={userId:adminId,role:'Admin',isRootAdmin:false};
    const window={from:'2026-01-01T00:00:00.123456Z',to:'2026-01-01T00:00:00.123457Z'};
    // Same peer actor, but only their actions on Agents may be disclosed.
    const ordinary=await audit.list(actor,{...window,actorId:peerId});
    assert.deepEqual(new Set(ordinary.items.map(r=>r.logId)),new Set([ids[1],ids[2]]));
    assert.equal((await audit.list(actor,{...window,targetId:peerId})).items.length,0);
    assert.equal((await audit.list(actor,{...window,actorId:agentId})).items[0].logId,ids[3]);
    assert.equal((await audit.list(actor,{...window,actorId:adminId})).items[0].logId,ids[4]);
    assert.equal((await audit.list(actor,{...window,actorId:'unknown:cognito'})).items.some(r=>r.logId===ids[5]),false);
    const root=await audit.list({...actor,isRootAdmin:true},{...window,actorId:peerId});
    assert.equal(root.items.length,3);
    // Walk one row at a time while each read itself appends another audit row.
    const seen=[];let cursor;
    do {
      const page=await audit.list(actor,{...window,actorId:peerId,pageSize:'1',...(cursor?{cursor}:{})});
      seen.push(...page.items.map(r=>r.logId));cursor=page.nextCursor;
    }while(cursor);
    assert.equal(new Set(seen).size,2);assert.equal(seen.length,2);
    assert.ok((await client.query("SELECT 1 FROM audit_log WHERE entity_id='audit:list' AND agent_id=$1",[adminId])).rowCount>0);
    console.log('PASS: real PostgreSQL visibility, filters, microsecond cursor pagination and audit-read logging; fixtures rolled back.');
  }finally {await client.query('ROLLBACK');client.release();await shared.closePool();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
