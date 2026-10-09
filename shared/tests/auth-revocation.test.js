'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {authenticate,remoteUserStatusCheck}=require('../auth');
const {createReq,createRes,run}=require('./helpers');
test('verified iat reaches active checks and an older session cannot share a newer cache result',async()=>{
  const verifier={verify:async token=>({sub:'same-user',iat:token==='new'?200:100,client_id:'web','cognito:groups':['Agent']})};
  const seen=[];
  const mw=authenticate({verifier,serviceClientIds:[],checkActive:async(id,{payload})=>{seen.push(payload.iat);return payload.iat>150}});
  const call=token=>run(mw,createReq({path:'/x',headers:{Authorization:`Bearer ${token}`}}),createRes());
  assert.equal((await call('new')).err,undefined);
  assert.equal((await call('old')).err.code,'UNAUTHENTICATED');
  assert.deepEqual(seen,[200,100]);
});
test('remote active check enforces cutoff and pending identity synchronization',async()=>{
  const http=require('../http-client');const original=http.callService;
  let data={status:'Active',tokensValidAfter:150,authSyncPending:false};
  http.callService=async()=>({data});
  try {
    const check=remoteUserStatusCheck({baseUrl:'https://internal.example'});
    assert.equal(await check('user',{payload:{iat:200}}),true);
    assert.equal(await check('user',{payload:{iat:150}}),false);
    data={...data,authSyncPending:true};
    assert.equal(await check('user',{payload:{iat:200}}),false);
  } finally { http.callService=original; }
});
