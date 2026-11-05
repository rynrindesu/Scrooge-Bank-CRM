'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAuth}=require('../src/auth');
const config={domain:'https://example.auth.ap-southeast-1.amazoncognito.com',clientId:'web',callback:'http://localhost:5173/auth/callback',logout:'http://localhost:5173/'};
function fixture(identity={}) {
  const audits=[]; const db={writeAudit:async(tx,e)=>audits.push(e),withTransaction:async f=>f(db),query:async()=>({rows:[]})};
  return {auth:createAuth(db,identity,{},config),audits};
}
test('OAuth is authorization code + PKCE with a fixed redirect',()=>{
  const {auth}=fixture();const u=new URL(auth.login({state:'a'.repeat(43),codeChallenge:'b'.repeat(43)}).authorizationUrl);
  assert.equal(u.searchParams.get('response_type'),'code');
  assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  assert.equal(u.searchParams.get('redirect_uri'),config.callback);
  assert.throws(()=>auth.login({state:'a'.repeat(43),codeChallenge:'b'.repeat(43),redirectUri:'https://evil.example'}),{code:'VALIDATION_FAILED'});
});
test('forgot-password responses do not distinguish an unknown account',async()=>{
  const known=fixture({forgot:async()=>{}});
  const unknown=fixture({forgot:async()=>{throw Object.assign(new Error('unknown'),{name:'UserNotFoundException'})}});
  assert.deepEqual(await known.auth.forgot({email:'a@example.com'}),await unknown.auth.forgot({email:'b@example.com'}));
});
test('failed reset audit never receives the supplied code or password',async()=>{
  const {auth,audits}=fixture({confirm:async()=>{throw Object.assign(new Error('bad code'),{name:'CodeMismatchException'})}});
  await assert.rejects(auth.reset({email:'a@example.com',code:'123456',newPassword:'NeverLogThis!42'}),{code:'VALIDATION_FAILED'});
  const serialized=JSON.stringify(audits);
  assert.equal(serialized.includes('123456'),false);assert.equal(serialized.includes('NeverLogThis'),false);
  assert.equal(audits[0].afterValue.result,'Failure');
});
test('failed code exchange has an audit event without OAuth secrets',async()=>{
  const {auth,audits}=fixture({tokens:async()=>{throw new Error('network failure')}});
  await assert.rejects(auth.exchange({code:'private-code',codeVerifier:'v'.repeat(43)}),{code:'DEPENDENCY_UNAVAILABLE'});
  assert.equal(JSON.stringify(audits).includes('private-code'),false);
});

function sessionFixture({mfaList, factors=[], factorError, getError, status='Active', claims={}, syncPending=false, profile={}, mfaExemptSubjects}={}) {
  const audits=[],updates=[],factorTokens=[];
  const user={user_id:'user-1',role:'Admin',is_root_admin:true,status,tokens_valid_after:0,mfa_enabled:false,...profile};
  const db={writeAudit:async(tx,e)=>audits.push(e),withTransaction:async f=>f(db),query:async(sql,args)=>{
    if(sql.startsWith('SELECT * FROM "user"'))return{rows:[user],rowCount:1};
    if(sql.startsWith('SELECT 1 FROM identity_job'))return{rows:[],rowCount:syncPending ? 1 : 0};
    if(sql.startsWith('UPDATE'))updates.push(args);
    return{rows:[],rowCount:0};
  }};
  const identity={
    tokens:async()=>({access_token:'access-secret',refresh_token:'refresh-secret',expires_in:900}),
    verify:async()=>({sub:'user-1',iat:100,'cognito:groups':['RootAdmin'],...claims}),
    get:async()=>{if(getError)throw getError;return{UserMFASettingList:mfaList}},
    authFactors:async token=>{factorTokens.push(token);if(factorError)throw factorError;return{ConfiguredUserAuthFactors:factors}},
  };
  return{auth:createAuth(db,identity,{},{...config,mfaExemptSubjects}),audits,updates,factorTokens,user};
}
const exchangeInput={code:'private-code',codeVerifier:'v'.repeat(43)};
test('first complete login activates pending Root Admin, Admin and Agent accounts exactly once',async()=>{
  for (const [role,is_root_admin,group] of [['Admin',true,'RootAdmin'],['Admin',false,'Admin'],['Agent',false,'Agent']]) {
    const f=sessionFixture({status:'PendingRegistration',factors:['SOFTWARE_TOKEN'],
      profile:{role,is_root_admin},claims:{'cognito:groups':[group]}});
    const result=await f.auth.exchange(exchangeInput);
    assert.equal(result.user.status,'Active');
    assert.equal(result.user.mfaEnabled,true);
    assert.deepEqual(f.audits[0],{crudAction:'Update',entityId:'user-1',agentId:'user-1',
      attributeName:'status',beforeValue:'PendingRegistration',afterValue:'Active'});
    assert.equal(f.audits[1].afterValue.event,'LOGIN');
    await f.auth.exchange(exchangeInput);
    assert.equal(f.updates.length,1);
    assert.equal(f.audits.filter(a=>a.attributeName==='status').length,1);
  }
});
test('refresh cannot activate a pending registration even with configured MFA',async()=>{
  const f=sessionFixture({status:'PendingRegistration',factors:['SOFTWARE_TOKEN']});
  await assert.rejects(f.auth.refresh({refreshToken:'refresh-secret'}),{code:'UNAUTHENTICATED'});
  assert.equal(f.user.status,'PendingRegistration');
  assert.equal(f.updates.length,0);
  assert.equal(f.audits.length,0);
});
test('an allowlisted pending account can activate and refresh with MFA still disabled',async()=>{
  const f=sessionFixture({status:'PendingRegistration',mfaExemptSubjects:new Set(['user-1']),
    profile:{role:'Agent',is_root_admin:false},claims:{'cognito:groups':['Agent']}});
  await assert.rejects(f.auth.refresh({refreshToken:'refresh-secret'}),{code:'UNAUTHENTICATED'});
  const result=await f.auth.exchange(exchangeInput);
  assert.equal(result.user.status,'Active');
  assert.equal(result.user.mfaEnabled,false);
  assert.equal((await f.auth.refresh({refreshToken:'refresh-secret'})).user.mfaEnabled,false);
  assert.deepEqual(f.updates,[['user-1',false]]);
  assert.deepEqual(f.audits.map(a=>a.attributeName || a.afterValue.event),['status','LOGIN']);
  assert.deepEqual(f.factorTokens,['access-secret','access-secret','access-secret']);
});
test('incomplete or unauthorized login leaves registration pending without a success audit',async()=>{
  for (const options of [
    {factors:[]}, {factorError:new Error('unavailable')},
    {getError:Object.assign(new Error(),{name:'NotAuthorizedException'})},
    {claims:{'cognito:groups':['Agent']}}, {profile:{tokens_valid_after:100}},
    {profile:{credentials_valid_after:150},claims:{auth_time:100}}, {syncPending:true},
  ]) {
    const f=sessionFixture({status:'PendingRegistration',factors:['SOFTWARE_TOKEN'],...options});
    await assert.rejects(f.auth.exchange(exchangeInput));
    assert.equal(f.user.status,'PendingRegistration');
    assert.equal(f.updates.length,0);
    assert.deepEqual(f.audits.map(a=>a.afterValue.result),['Failure']);
  }
});
test('hosted-login TOTP enrollment works when the MFA preference list is absent',async()=>{
  const f=sessionFixture({factors:['PASSWORD','SOFTWARE_TOKEN']});
  const result=await f.auth.exchange(exchangeInput);
  assert.equal(result.user.mfaEnabled,true);
  assert.deepEqual(f.factorTokens,['access-secret']);
  assert.equal(f.updates.length,1);
  assert.equal(f.audits[0].afterValue.event,'LOGIN');
  assert.equal(JSON.stringify(f.audits).includes('secret'),false);
});
test('refresh also recognizes configured TOTP with an empty preference list',async()=>{
  const f=sessionFixture({mfaList:[],factors:['SOFTWARE_TOKEN']});
  assert.equal((await f.auth.refresh({refreshToken:'refresh-secret'})).user.mfaEnabled,true);
  assert.equal(f.audits.length,0);
});
test('explicit TOTP preference still works without an extra factor lookup',async()=>{
  const f=sessionFixture({mfaList:['SOFTWARE_TOKEN_MFA']});
  assert.equal((await f.auth.exchange(exchangeInput)).user.mfaEnabled,true);
  assert.deepEqual(f.factorTokens,[]);
});
test('tokens without configured TOTP do not grant a session',async()=>{
  for(const factors of [[],['PASSWORD','EMAIL_OTP'],['SOFTWARE_TOKEN_MFA']]){
    const f=sessionFixture({factors});
    await assert.rejects(f.auth.exchange(exchangeInput),{code:'UNAUTHENTICATED',message:'MFA setup is required'});
    assert.equal(f.updates.length,0);
    assert.equal(f.audits[0].afterValue.result,'Failure');
  }
});
test('an exemption for a different subject cannot activate an unenrolled pending account',async()=>{
  const f=sessionFixture({status:'PendingRegistration',mfaExemptSubjects:new Set(['different-user'])});
  await assert.rejects(f.auth.exchange(exchangeInput),{code:'UNAUTHENTICATED',message:'MFA setup is required'});
  assert.equal(f.user.status,'PendingRegistration');
  assert.deepEqual(f.updates,[]);
  assert.deepEqual(f.audits.map(a=>a.afterValue.result),['Failure']);
});
test('factor lookup failure cannot bypass MFA',async()=>{
  const f=sessionFixture({factorError:new Error('unavailable')});
  await assert.rejects(f.auth.exchange(exchangeInput),{code:'DEPENDENCY_UNAVAILABLE'});
  assert.equal(f.updates.length,0);
});
test('configured MFA does not bypass disabled accounts or Cognito revocation',async()=>{
  const disabled=sessionFixture({factors:['SOFTWARE_TOKEN'],status:'Disabled'});
  await assert.rejects(disabled.auth.exchange(exchangeInput),{code:'UNAUTHENTICATED'});
  assert.equal(disabled.updates.length,0);
  const revoked=sessionFixture({getError:Object.assign(new Error(),{name:'NotAuthorizedException'})});
  await assert.rejects(revoked.auth.exchange(exchangeInput),{code:'UNAUTHENTICATED'});
  assert.deepEqual(revoked.factorTokens,[]);
});

test('successful direct password change and recovery revoke in a transaction; failure never revokes',async()=>{
  const {createUsers}=require('../src/users');
  const queries=[],audits=[];let inTransaction=false,fail=false;
  const db={query:async(sql,args)=>{
    assert.equal(inTransaction,true);queries.push(sql);
    return {rows:sql.startsWith('SELECT *')?[{user_id:'user-1'}]:[]};
  },writeAudit:async(tx,audit)=>{assert.equal(inTransaction,true);audits.push(audit);},withTransaction:async fn=>{
    inTransaction=true;try{return await fn(db);}finally{inTransaction=false;}
  }};
  const identity={changePassword:async()=>{if(fail)throw Object.assign(new Error(),{name:'NotAuthorizedException'});},confirm:async()=>{}};
  const auth=createAuth(db,identity,createUsers(db),config);
  const changed=await auth.change({userId:'user-1'},'private-token',{currentPassword:'PrivateOld!123',newPassword:'PrivateNew!123'});
  const logout=new URL(changed.logoutUrl);
  assert.equal(logout.origin,config.domain);
  assert.equal(logout.pathname,'/logout');
  assert.equal(logout.searchParams.get('logout_uri'),config.logout);
  assert.equal(logout.searchParams.get('client_id'),config.clientId);
  await auth.reset({email:'a@example.com',code:'987654',newPassword:'PrivateNew!123'});
  assert.equal(queries.filter(q=>q.includes("VALUES('SIGN_OUT'")).length,2);
  assert.deepEqual(audits.map(a=>a.afterValue.event),['PASSWORD_CHANGED','PASSWORD_RESET']);
  assert.ok(queries.some(q=>q.includes('GREATEST(tokens_valid_after')));
  assert.equal(/Private|987654|private-token/.test(JSON.stringify(audits)),false);
  fail=true;
  await assert.rejects(auth.change({userId:'user-1'},'private-token',{currentPassword:'PrivateOld!123',newPassword:'PrivateNew!123'}));
  assert.equal(queries.filter(q=>q.includes("VALUES('SIGN_OUT'")).length,2);
});

for (const name of ['CodeMismatchException','ExpiredCodeException']) {
  test(`${name} is rejected without a success record or session revocation`,async()=>{
    const {auth,audits}=fixture({confirm:async()=>{throw Object.assign(new Error('private provider text'),{name});}});
    await assert.rejects(auth.reset({email:'a@example.com',code:'123456',newPassword:'PrivateNew!123'}),{code:'VALIDATION_FAILED'});
    assert.deepEqual(audits.map(a=>a.afterValue),[{event:'RECOVERY_COMPLETED',result:'Failure'}]);
    assert.equal(/123456|PrivateNew|private provider/.test(JSON.stringify(audits)),false);
    // fixture has no users.revoke: reaching revocation would also fail this test.
  });
}
