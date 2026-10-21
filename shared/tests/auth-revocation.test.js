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
  http.callService=async(url,options)=>{
    assert.equal(url,'https://internal.example/api/users/user');
    assert.deepEqual(options,{timeoutMs:50000,totalTimeoutMs:50000,retries:1,retryConnectionErrorsOnly:true});
    return {data};
  };
  try {
    const check=remoteUserStatusCheck({baseUrl:'https://internal.example'});
    assert.equal(await check('user',{payload:{iat:200}}),true);
    assert.equal(await check('user',{payload:{iat:150}}),false);
    data={...data,authSyncPending:true};
    assert.equal(await check('user',{payload:{iat:200}}),false);
  } finally { http.callService=original; }
});

test('credential cutoffs apply to original authentication and cache keys distinguish auth_time',async()=>{
  const http=require('../http-client'),original=http.callService;
  http.callService=async()=>({data:{status:'Active',tokensValidAfter:0,credentialsValidAfter:150}});
  try {
    const check=remoteUserStatusCheck({baseUrl:'https://internal.example'});
    assert.equal(await check('user',{payload:{iat:300,auth_time:100}}),false);
    assert.equal(await check('user',{payload:{iat:300}}),false);
    assert.equal(await check('user',{payload:{iat:300,auth_time:200}}),true);
    const verifier={verify:async token=>({sub:'user',iat:300,auth_time:token==='new'?200:100,client_id:'web','cognito:groups':['Agent']})};
    const mw=authenticate({verifier,serviceClientIds:[],checkActive:check});
    const call=token=>run(mw,createReq({path:'/x',headers:{Authorization:`Bearer ${token}`}}),createRes());
    assert.equal((await call('new')).err,undefined);assert.equal((await call('old')).err.code,'UNAUTHENTICATED');
  } finally {http.callService=original;}
});
