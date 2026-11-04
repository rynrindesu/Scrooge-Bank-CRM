'use strict';
// Local PostgreSQL only; all users, jobs and audit fixtures roll back.
// Cognito is stubbed: this checks DB behavior, not live password acceptance.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const shared=require('@crm/shared');
const {createUsers}=require('../src/users');
const {createAuth}=require('../src/auth');
async function main(){
  if(!['127.0.0.1','localhost'].includes(process.env.DB_HOST)||process.env.NODE_ENV==='production')
    throw Error('This integration check is restricted to a local development database');
  const pool=await shared.getPool(),tx=await pool.connect();
  try{
    await tx.query('BEGIN');
    const id=randomUUID(),other=randomUUID();
    for(const userId of [id,other]) await tx.query(`INSERT INTO "user"(user_id,cognito_username,first_name,last_name,email,role,status)
      VALUES($1::uuid,$1::text,'Before','Name',$2,'Agent','Active')`,[userId,`${userId}@example.invalid`]);
    const db={query:(...args)=>tx.query(...args),withTransaction:fn=>fn(tx),auditChanges:shared.auditChanges,writeAudit:shared.writeAudit};
    const users=createUsers(db),actor={userId:id,role:'Agent',isRootAdmin:false};
    const changed=await users.update(actor,id,{firstName:'After',lastName:'Updated'});
    assert.equal(changed.firstName,'After');assert.equal(changed.role,'Agent');assert.equal(changed.status,'Active');
    await assert.rejects(users.update(actor,other,{firstName:'Unauthorized'}),{code:'NOT_FOUND'});
    const rows=(await tx.query('SELECT * FROM audit_log WHERE entity_id=$1 ORDER BY attribute_name',[id])).rows;
    assert.deepEqual(rows.map(r=>[r.attribute_name,r.before_value,r.after_value,r.agent_id]),[
      ['firstName','Before','After',id],['lastName','Name','Updated',id]
    ]);
    const identity={changePassword:async()=>{},confirm:async()=>{}};
    const auth=createAuth(db,identity,users,{domain:'https://example.invalid',clientId:'web',logout:'http://localhost:5173/'});
    await auth.change(actor,'private-token',{currentPassword:'PrivateOld!123',newPassword:'PrivateNew!123'});
    await auth.reset({email:`${id}@example.invalid`,code:'123456',newPassword:'PrivateReset!123'});
    const audit=(await tx.query('SELECT * FROM audit_log WHERE entity_id=$1 AND crud_action=$2',[id,'Create'])).rows;
    assert.deepEqual(new Set(audit.map(r=>JSON.parse(r.after_value).event)),new Set(['PASSWORD_CHANGED','PASSWORD_RESET']));
    assert.ok(audit.every(r=>r.date_time && r.agent_id===id && r.before_value===null));
    assert.equal(/Private|123456|private-token/.test(JSON.stringify(audit)),false);
    assert.equal((await tx.query("SELECT * FROM identity_job WHERE user_id=$1 AND kind='SIGN_OUT'",[id])).rowCount,2);
    assert.ok(Number((await tx.query('SELECT tokens_valid_after FROM "user" WHERE user_id=$1',[id])).rows[0].tokens_valid_after)>0);
    console.log('PASS: PostgreSQL self-profile, per-field audit, cross-user denial, password/reset audit and revocation jobs; all fixtures rolled back. Cognito stubbed.');
  }finally{await tx.query('ROLLBACK');tx.release();await shared.closePool();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
