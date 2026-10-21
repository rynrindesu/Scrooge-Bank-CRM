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
test('connection-only mode without service auth does not retry HTTP errors or generic timeouts/parsing errors',async () => {
  for (const failure of [401,403,404,500,502,503,504,new DOMException('timeout','TimeoutError'),new TypeError('bad URL')]) {
    const f=fakeFetch([typeof failure==='number'?response(failure):failure,response(200,{})]);
    await assert.rejects(callService('http://svc/api/users/test',{...connectionOnly,fetchImpl:f}),AppError);
    assert.equal(f.calls.length,1,String(failure));
  }
});
test('connection-only mode does not retry a failed connection for a write without an idempotency key',async () => {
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

test('authenticated requests allow one token refresh within the overall deadline',async (t) => {
  const config=require('../config'),http=require('../http-client');
  const keys=['COGNITO_TOKEN_URL','SERVICE_CLIENT_SECRET_ARN','CRM_HTTP_TEST_SECRET'];
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  process.env.COGNITO_TOKEN_URL='https://tokens.example/oauth2/token';
  process.env.SERVICE_CLIENT_SECRET_ARN='local:CRM_HTTP_TEST_SECRET';
  process.env.CRM_HTTP_TEST_SECRET=JSON.stringify({clientId:'fixture',clientSecret:'fixture-only'});
  config.resetConfigForTests();http.clearServiceToken();
  try {
    const token={ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
    const refreshed={ok:true,json:async()=>({access_token:'fresh-fixture-token',expires_in:3600})};
    const reset=()=>Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});
    const url='http://svc/api/users/test';
    const options={...connectionOnly,auth:true};

    await t.test('a 401 refreshes the token in both retry modes and resends with the new token',async () => {
      for(const retryConnectionErrorsOnly of [true,false]) {
        http.clearServiceToken();
        const f=fakeFetch([token,response(401),refreshed,response(200,{status:'Active'})]);
        const result=await callService(url,{...options,retryConnectionErrorsOnly,fetchImpl:f});
        assert.equal(result.data.status,'Active');
        assert.deepEqual(f.calls.map(call=>call.url),[process.env.COGNITO_TOKEN_URL,url,process.env.COGNITO_TOKEN_URL,url]);
        assert.equal(f.calls[1].init.headers.Authorization,'Bearer fixture-token');
        assert.equal(f.calls[3].init.headers.Authorization,'Bearer fresh-fixture-token');
      }
    });

    await t.test('a second 401 never refreshes again, even after a connection retry',async () => {
      for(const connectionRetry of [false,true]) {
        http.clearServiceToken();
        const f=fakeFetch([token,response(401),refreshed,...(connectionRetry?[reset()]:[]),response(401)]);
        await assert.rejects(callService(url,{...options,fetchImpl:f}),{code:'INTERNAL_ERROR'});
        assert.equal(f.calls.length,connectionRetry?5:4);
        assert.equal(f.calls.filter(call=>call.url===process.env.COGNITO_TOKEN_URL).length,2);
      }
    });

    await t.test('other HTTP errors neither refresh the token nor retry the lookup',async () => {
      for(const status of [403,404,500,502,503,504]) {
        http.clearServiceToken();
        const f=fakeFetch([token,response(status)]);
        await assert.rejects(callService(url,{...options,fetchImpl:f}),AppError);
        assert.equal(f.calls.length,2,String(status));
      }
    });

    await t.test('one connection retry and one token refresh can succeed in either order',async () => {
      for(const connectionFirst of [true,false]) {
        http.clearServiceToken();
        const f=fakeFetch(connectionFirst
          ?[token,reset(),response(401),refreshed,response(200,{status:'Active'})]
          :[token,response(401),refreshed,reset(),response(200,{status:'Active'})]);
        const result=await callService(url,{...options,fetchImpl:f});
        assert.equal(result.data.status,'Active');
        assert.equal(f.calls.length,5,'two token requests and three lookup attempts');
        assert.equal(f.calls[4].init.headers.Authorization,'Bearer fresh-fixture-token');
      }
    });

    await t.test('initial token acquisition cannot start a lookup after the deadline',async () => {
      http.clearServiceToken();
      let deliver,calls=0;
      const stalled=async()=>{calls++;return new Promise(resolve=>{deliver=resolve;});};
      try {
        await assert.rejects(callService(url,{...options,totalTimeoutMs:40,fetchImpl:stalled}),{code:'DEPENDENCY_UNAVAILABLE'});
      } finally {
        deliver?.(token);await new Promise(resolve=>setImmediate(resolve));
      }
      assert.equal(calls,1,'a late token must not start a lookup after expiry');
    });

    await t.test('a late refreshed token cannot resend the lookup after the deadline',async () => {
      http.clearServiceToken();
      const calls=[];
      let deliver;
      const stalled=async (requestUrl,init)=>{
        calls.push({url:requestUrl,init});
        if(calls.length===1)return token;
        if(calls.length===2)return response(401);
        if(calls.length===3)return new Promise(resolve=>{deliver=resolve;});
        return response(200,{status:'Active'});
      };
      try {
        await assert.rejects(callService(url,{...options,totalTimeoutMs:40,fetchImpl:stalled}),{code:'DEPENDENCY_UNAVAILABLE'});
      } finally {
        deliver?.(refreshed);await new Promise(resolve=>setImmediate(resolve));
      }
      assert.deepEqual(calls.map(call=>call.url),[process.env.COGNITO_TOKEN_URL,url,process.env.COGNITO_TOKEN_URL]);
      assert.ok(calls[1].init.signal.aborted);
    });

    await t.test('a connection retry after token refresh cannot outlive the original deadline',async () => {
      http.clearServiceToken();
      const f=fakeFetch([token,response(401),refreshed,reset(),response(200,{status:'Active'})]);
      await assert.rejects(callService(url,{...options,totalTimeoutMs:40,fetchImpl:f}),{code:'DEPENDENCY_UNAVAILABLE'});
      await new Promise(resolve=>setTimeout(resolve,220));
      assert.equal(f.calls.length,4,'no lookup is sent after the expired retry delay');
    });
  } finally {
    for(const key of keys)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
    config.resetConfigForTests();http.clearServiceToken();
  }
});
