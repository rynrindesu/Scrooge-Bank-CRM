'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {connectWithRetry} = require('../db');

test('a connection can resume after transient failures without repeating application work',async () => {
  let clock=0, attempts=0;
  const client={query:() => { throw new Error('Acquisition must not execute SQL'); }};
  const pool={connect:async () => {
    if (++attempts < 3) { clock+=300; throw Object.assign(new Error('resuming'),{code:'57P03'}); }
    return client;
  }};
  assert.equal(await connectWithRetry(pool,{timeoutMs:5000,now:() => clock,wait:async ms => {clock+=ms;}}),client);
  assert.equal(attempts,3);
});

test('credentials errors fail immediately instead of waiting/retrying',async () => {
  let attempts=0;
  const error=Object.assign(new Error('authentication failed'),{code:'28P01'});
  await assert.rejects(connectWithRetry({connect:async () => {attempts++;throw error;}}),error);
  assert.equal(attempts,1);
});

test('a hung final attempt is bounded and a late client is destroyed',async () => {
  let deliver, calls=0;
  const pool={connect:() => {calls++;return new Promise(resolve => {deliver=resolve;});}};
  const started=performance.now();
  await assert.rejects(connectWithRetry(pool,{timeoutMs:40}),{code:'ETIMEDOUT'});
  assert.ok(performance.now()-started < 1000,'must not wait for the driver timeout');
  const releases=[];
  deliver({release:destroy => releases.push(destroy)});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(releases,[true]);
  assert.equal(calls,1);
});

test('retry delays cannot push a new connection attempt beyond the overall deadline',async () => {
  let clock=0, calls=0;
  const pool={connect:async () => {calls++;clock+=59;throw Object.assign(new Error('unavailable'),{code:'ECONNREFUSED'});}};
  await assert.rejects(connectWithRetry(pool,{timeoutMs:60,now:() => clock,wait:async ms => {clock+=ms;}}),{code:'ETIMEDOUT'});
  assert.equal(calls,1);
  assert.equal(clock,60);
});

test('a connection arriving at the deadline is released and never used',async () => {
  let clock=0, destroyed=false;
  await assert.rejects(connectWithRetry({connect:async () => {
    clock=60;
    return {release:value => {destroyed=value;}};
  }},{timeoutMs:60,now:() => clock}),{code:'ETIMEDOUT'});
  assert.equal(destroyed,true);
});
