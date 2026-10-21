'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS='internal';
const test=require('node:test'),assert=require('node:assert/strict');
const shared=require('@crm/shared');
const {createApp}=require('../src/app');
const id='22222222-2222-4222-8222-222222222222';
test('audit HTTP endpoint denies anonymous, Agent, disabled Admin and service callers',async()=>{
  const claims={admin:{sub:id,iat:100,'cognito:groups':['Admin']},root:{sub:id,iat:100,'cognito:groups':['RootAdmin']},
    agent:{sub:id,iat:100,'cognito:groups':['Agent']},service:{client_id:'internal',scope:'crm/internal'}};
  let activeRole='Admin',root=false,disabled=false,reads=0,writes=0;
  const db={...shared,withTransaction:fn=>fn(db),writeAudit:async()=>{writes++;},query:async sql=>{
    if(sql.includes('SELECT u.*'))return {rows:[{user_id:id,role:activeRole,is_root_admin:root,status:disabled?'Disabled':'Active',tokens_valid_after:0}]};
    if(sql.includes('FROM audit_log a')) {reads++;return {rows:[]};}
    throw Error('Unexpected query');
  }};
  const {app}=createApp({db,identity:{},config:{},verifier:{verify:async token=>{if(!claims[token])throw Error('bad token');return claims[token];}}});
  const server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',error=>error?reject(error):resolve(s));s.on('error',reject);});
  const call=(token,method='GET')=>fetch(`http://127.0.0.1:${server.address().port}/api/users/audit-logs`,{method,headers:token?{Authorization:`Bearer ${token}`}:{}});
  try {
    assert.equal((await call()).status,401);assert.equal((await call('tampered')).status,401);
    activeRole='Agent';assert.equal((await call('agent')).status,403);
    assert.equal((await call('service')).status,403);
    activeRole='Admin';disabled=true;assert.equal((await call('admin')).status,401);
    assert.equal(reads,0);assert.equal(writes,0);
    disabled=false;assert.equal((await call('admin')).status,200);
    root=true;assert.equal((await call('root')).status,200);
    for(const method of ['POST','DELETE'])assert.equal((await call('root',method)).status,404);
    // PUT reaches PUT /api/users/:userId, which rejects 'audit-logs' as a userId.
    assert.equal((await call('root','PUT')).status,400);
    assert.equal(reads,2);assert.equal(writes,2);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
