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
