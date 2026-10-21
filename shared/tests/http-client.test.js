'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { callService } = require('../http-client');
const { AppError } = require('../errors');
const { runWithContext } = require('../context');

function response(status, body) {
  return { status, ok: status < 300, headers: new Map(), text: async () => (body === undefined ? '' : JSON.stringify(body)) };
}

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  fn.calls = calls;
  return fn;
}

test('GET retries on 503 then succeeds, forwarding X-Request-Id', async () => {
  const f = fakeFetch([response(503), response(200, { ok: true })]);
  const out = await runWithContext({ requestId: 'rid-1' }, () => callService('http://svc/api/x', { auth: false, fetchImpl: f }));
  assert.equal(out.status, 200);
  assert.deepEqual(out.data, { ok: true });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].init.headers['X-Request-Id'], 'rid-1');
});

test('POST without an idempotency key is not retried (STD-S2S-04)', async () => {
  const f = fakeFetch([response(503), response(200, {})]);
  await assert.rejects(() => callService('http://svc/api/x', { method: 'POST', body: {}, auth: false, fetchImpl: f }), (e) => e.code === 'DEPENDENCY_UNAVAILABLE');
  assert.equal(f.calls.length, 1);
});

test('POST with an idempotency key is retried and sends the header', async () => {
  const f = fakeFetch([new Error('ECONNRESET'), response(201, { id: 1 })]);
  const out = await callService('http://svc/api/x', { method: 'POST', body: {}, idempotencyKey: 'k-1', auth: false, fetchImpl: f });
  assert.equal(out.status, 201);
  assert.equal(f.calls[1].init.headers['Idempotency-Key'], 'k-1');
});

test('upstream standard errors are passed through', async () => {
  const f = fakeFetch([response(409, { error: { code: 'DUPLICATE', message: 'A client with this email already exists' } })]);
  await assert.rejects(
    () => callService('http://svc/api/clients', { method: 'POST', body: {}, auth: false, fetchImpl: f }),
    (e) => e instanceof AppError && e.code === 'DUPLICATE' && /email/.test(e.message),
  );
});

test('gives up with DEPENDENCY_UNAVAILABLE after retries (STD-S2S-05)', async () => {
  const f = fakeFetch([response(503), response(503), response(503), response(503)]);
  await assert.rejects(() => callService('http://svc/api/x', { auth: false, fetchImpl: f }), (e) => e.code === 'DEPENDENCY_UNAVAILABLE');
  assert.equal(f.calls.length, 4);
});

const connectionOnly = {auth:false,retries:1,retryConnectionErrorsOnly:true,totalTimeoutMs:1000};
test('connection-only mode retries one dropped connection, including fetch cause codes',async () => {
  const reset=Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});
  const f=fakeFetch([reset,response(200,{status:'Active'})]);
  const result=await callService('http://svc/api/users/test',{...connectionOnly,fetchImpl:f});
  assert.equal(result.data.status,'Active');assert.equal(f.calls.length,2);
});
test('connection-only retries stop after the second failed connection',async () => {
  const error=Object.assign(new Error('refused'),{code:'ECONNREFUSED'});
  const f=fakeFetch([error,error,response(200,{})]);
  await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,fetchImpl:f}),{code:'DEPENDENCY_UNAVAILABLE'});
  assert.equal(f.calls.length,2);
});
test('connection-only mode does not retry HTTP errors or generic timeouts/parsing errors',async () => {
  for (const failure of [401,403,404,500,502,503,504,new DOMException('timeout','TimeoutError'),new TypeError('bad URL')]) {
    const f=fakeFetch([typeof failure==='number'?response(failure):failure,response(200,{})]);
    await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,fetchImpl:f}),AppError);
    assert.equal(f.calls.length,1,String(failure));
  }
});
test('connection-only mode never replays a write without an idempotency key',async () => {
  const f=fakeFetch([Object.assign(new Error('reset'),{code:'ECONNRESET'}),response(200,{})]);
  await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,method:'POST',body:{},fetchImpl:f}),AppError);
  assert.equal(f.calls.length,1);
});
test('the overall deadline bounds hanging fetch and body reads, aborting the request',async () => {
  for (const stage of ['fetch','body']) {
    let signal,calls=0;
    const fetchImpl=async (url,init)=>{
      calls++;signal=init.signal;
      if(stage==='fetch')return new Promise(()=>{});
      return {...response(200),text:()=>new Promise(()=>{})};
    };
    const start=performance.now();
    await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,totalTimeoutMs:40,fetchImpl}),{code:'DEPENDENCY_UNAVAILABLE'});
    assert.ok(performance.now()-start<1000,stage);assert.equal(calls,1);assert.ok(signal.aborted);
  }
});
test('retry delay shares the overall deadline and cannot issue a request after expiry',async () => {
  const f=fakeFetch([Object.assign(new Error('reset'),{code:'ECONNRESET'}),response(200,{})]);
  await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,totalTimeoutMs:40,fetchImpl:f}),AppError);
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(f.calls.length,1);
});

test('connection-only auth does not refresh/replay HTTP 401; token acquisition shares the overall deadline',async () => {
  const config=require('../config'),http=require('../http-client');
  const keys=['COGNITO_TOKEN_URL','SERVICE_CLIENT_SECRET_ARN','CRM_HTTP_TEST_SECRET'];
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  process.env.COGNITO_TOKEN_URL='https://tokens.example/oauth2/token';
  process.env.SERVICE_CLIENT_SECRET_ARN='local:CRM_HTTP_TEST_SECRET';
  process.env.CRM_HTTP_TEST_SECRET=JSON.stringify({clientId:'fixture',clientSecret:'fixture-only'});
  config.resetConfigForTests();http.clearServiceToken();
  try {
    const token={ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
    const f=fakeFetch([token,response(401),response(200,{})]);
    await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,auth:true,fetchImpl:f}),{code:'INTERNAL_ERROR'});
    assert.equal(f.calls.length,2,'one token request and one rejected lookup only');
    http.clearServiceToken();
    let deliver,calls=0;
    const stalled=async()=>{calls++;return new Promise(resolve=>{deliver=resolve;});};
    await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,auth:true,totalTimeoutMs:40,fetchImpl:stalled}),{code:'DEPENDENCY_UNAVAILABLE'});
    deliver(token);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,1,'a late token must not start a lookup after expiry');
  } finally {
    for(const key of keys)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
    config.resetConfigForTests();http.clearServiceToken();
  }
});
