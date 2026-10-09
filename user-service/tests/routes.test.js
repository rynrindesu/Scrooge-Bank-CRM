'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS='internal';
const test=require('node:test'),assert=require('node:assert/strict');
const shared=require('@crm/shared');
const {createApp}=require('../src/app');
const id='22222222-2222-4222-8222-222222222222';
const config={domain:'https://crm.example.com',clientId:'web',callback:'http://localhost:5173/auth/callback',logout:'http://localhost:5173/'};
const agent={user_id:id,first_name:'A',last_name:'B',email:'a@example.com',status:'Active',role:'Agent',is_root_admin:false,tokens_valid_after:0,auth_sync_pending:false};
const payloads={agent:{sub:id,iat:100,client_id:'web','cognito:groups':['Agent']},
  service:{client_id:'internal',scope:'crm/internal'},wrongscope:{client_id:'internal',scope:'other'}};
const verifier={verify:async token=>{if(!payloads[token])throw new Error('bad signature');return payloads[token]}};
test('HTTP routes reject missing/bad tokens, privilege escalation and inappropriate service callers',async()=>{
  let dbTouched=0;
  const db={...shared,query:async(sql)=>{
    dbTouched++;
    if(sql.includes('identity_job')&&!sql.includes('SELECT u.*'))return{rows:[],rowCount:0};
    return{rows:[agent],rowCount:1};
  }};
  const {app}=createApp({db,identity:{},config,verifier});
  const server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',err=>err ? reject(err) : resolve(s))});
  const base=`http://127.0.0.1:${server.address().port}`;
  const call=(path,token,method='GET',body)=>fetch(base+path,{method,headers:{...(token&&{Authorization:`Bearer ${token}`}),...(body&&{'Content-Type':'application/json'})},...(body&&{body:JSON.stringify(body)})});
  try{
    assert.equal((await call('/health')).status,200);assert.equal(dbTouched,0);
    assert.equal((await call('/api/users')).status,401);
    assert.equal((await call('/api/users','tampered')).status,401);
    assert.equal((await call('/api/users','agent','POST',{role:'Admin'})).status,403);
    assert.equal((await call('/api/users/me','agent','PUT',{role:'Admin'})).status,400);
    for(const body of [{status:'Active'},{isRootAdmin:true},{email:'other@example.com'},{userId:'someone-else'}])
      assert.equal((await call('/api/users/me','agent','PUT',body)).status,400);
    assert.equal((await call('/api/users/me/password',undefined,'PUT',{currentPassword:'OldSecret!123',newPassword:'NewSecret!123'})).status,401);
    assert.equal((await call('/api/users/me/password','service','PUT',{currentPassword:'OldSecret!123',newPassword:'NewSecret!123'})).status,403);
    assert.equal((await call('/api/users','service')).status,403);
    assert.equal((await call(`/api/users/${id}`,'wrongscope')).status,403);
    const status=await call(`/api/users/${id}`,'service');assert.equal(status.status,200);
    const body=await status.json();assert.equal(body.status,'Active');assert.equal(body.email,undefined);
  }finally{await new Promise(resolve=>server.close(resolve))}
});
