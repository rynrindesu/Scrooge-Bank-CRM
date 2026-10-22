'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createUsers}=require('../src/users');
const {createAuth}=require('../src/auth');
const actor={userId:'admin',role:'Admin',isRootAdmin:false};
const admin={user_id:'admin',role:'Admin',status:'Active',is_root_admin:false};
const agent={user_id:'agent',role:'Agent',status:'Active',created_by:'admin',is_root_admin:false,email:'agent@example.com'};
const config={domain:'https://identity.example.com',clientId:'web',logout:'https://app.example.com/'};
function fixture({rollback=false}={}) {
  let inTransaction=false;
  const notified=[],writes=[];
  const db={
    withTransaction:async fn => {
      assert.equal(inTransaction,false);inTransaction=true;
      try {const result=await fn(db);if(rollback)throw new Error('Commit failed');return result;}
      finally {inTransaction=false;}
    },
    query:async (sql,args=[]) => {
      assert.equal(inTransaction,true);writes.push(sql);
      if(sql.startsWith('SELECT * FROM "user"'))return {rows:[args[0]==='admin'?admin:agent]};
      if(sql.startsWith('UPDATE "user"'))return {rows:[{...agent,status:'Disabled'}]};
      if(sql.startsWith('INSERT INTO identity_job'))return {rows:[{job_id:'job',state:'Pending'}]};
      return {rows:[],rowCount:0};
    },
    isUniqueViolation:() => false,writeAudit:async () => {},auditChanges:async () => {}
  };
  const users=createUsers(db,{notifyJob:async id => {assert.equal(inTransaction,false);notified.push(id);}});
  const auth=createAuth(db,{changePassword:async () => {},confirm:async () => {}},users,config);
  return {users,auth,notified,writes};
}
const actions={
  create:f => f.users.queueCreate(null,{role:'Admin',email:'root@example.com'},'bootstrap',true),
  disable:f => f.users.disable(actor,'agent',{reason:'Account closed'}),
  logout:f => f.auth.logout(actor),
  change:f => f.auth.change(actor,'token',{currentPassword:'PreviousSecret!123',newPassword:'ReplacementSecret!123'}),
  reset:f => f.auth.reset({email:'agent@example.com',code:'123456',newPassword:'ReplacementSecret!123'})
};
for(const [name,action] of Object.entries(actions)) {
  test(`${name} notifies only after the identity job commits`,async () => {
    const f=fixture();await action(f);
    assert.deepEqual(f.notified,['job']);
    assert.ok(f.writes.some(sql => sql.startsWith('INSERT INTO identity_job')));
  });
  test(`${name} never publishes a rolled-back identity job`,async () => {
    const f=fixture({rollback:true});
    await assert.rejects(action(f),/Commit failed/);
    assert.deepEqual(f.notified,[]);
  });
}
