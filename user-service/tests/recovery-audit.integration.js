'use strict';
// Local SQL integration. No AWS calls; fixture users, events and audits roll back.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const shared=require('@crm/shared');
const {createRecoveryAudit}=require('../src/recovery-audit');
async function main(){
  if(!['127.0.0.1','localhost'].includes(process.env.DB_HOST)||process.env.NODE_ENV==='production')
    throw Error('Local development database required');
  const pool=await shared.getPool(),tx=await pool.connect();
  try{
    await tx.query('BEGIN');
    const userId=randomUUID(),eventId=randomUUID();
    await tx.query(`INSERT INTO "user"(user_id,cognito_username,first_name,last_name,email,role)
      VALUES($1::uuid,$1::text,'Recovery','Fixture',$2,'Agent')`,[userId,`${userId}@example.invalid`]);
    const config={poolId:'pool',clientId:'web',recoveryQueueUrl:'https://sqs.example/queue'};
    const event={version:1,eventId,event:'PASSWORD_RESET',userPoolId:'pool',clientId:'web',userId,occurredAt:'2026-01-01T00:00:00.000Z'};
    let failAudit=false,acknowledged=0;
    const db={logger:{warn:()=>{}},withTransaction:async fn=>{
      await tx.query('SAVEPOINT delivery');
      try{const result=await fn({query:(sql,args)=>{
        if(failAudit&&sql.startsWith('INSERT INTO audit_log'))throw Error('simulated failure');
        return tx.query(sql,args);
      }});await tx.query('RELEASE SAVEPOINT delivery');return result;}
      catch(e){await tx.query('ROLLBACK TO SAVEPOINT delivery');throw e;}
    }};
    const client={send:async cmd=>{
      if(cmd.constructor.name==='ReceiveMessageCommand')return{Messages:[{Body:JSON.stringify(event),ReceiptHandle:'receipt'}]};
      acknowledged++;return{};
    }};
    const drain=createRecoveryAudit(db,config,{client});
    failAudit=true;
    assert.deepEqual(await drain(),{imported:0,failed:1});assert.equal(acknowledged,0);
    assert.equal((await tx.query('SELECT 1 FROM recovery_audit_event WHERE event_id=$1',[eventId])).rowCount,0);
    failAudit=false;
    assert.deepEqual(await drain(),{imported:1,failed:0});
    // Later credential cutoff cannot be lowered by late/duplicate evidence.
    const later=1767225700;
    await tx.query('UPDATE "user" SET credentials_valid_after=$2 WHERE user_id=$1',[userId,later]);
    assert.deepEqual(await drain(),{imported:0,failed:0});
    const audit=(await tx.query('SELECT * FROM audit_log WHERE entity_id=$1',[userId])).rows;
    assert.equal(audit.length,1);assert.equal(audit[0].agent_id,userId);
    assert.equal(audit[0].date_time.toISOString(),event.occurredAt);
    assert.equal(JSON.parse(audit[0].after_value).evidence,'CognitoPostConfirmation');
    assert.equal(Number((await tx.query('SELECT credentials_valid_after FROM "user" WHERE user_id=$1',[userId])).rows[0].credentials_valid_after),later);
    assert.equal((await tx.query('SELECT 1 FROM identity_job WHERE user_id=$1',[userId])).rowCount,0);
    assert.equal((await tx.query("SELECT has_table_privilege(current_user,'recovery_audit_event','DELETE') AS allowed")).rows[0].allowed,false);
    console.log('PASS: real SQL rollback/retry, deduplication, attributed source-time audit, cutoff preservation and restricted grants; all fixtures rolled back.');
  }finally{await tx.query('ROLLBACK');tx.release();await shared.closePool();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
