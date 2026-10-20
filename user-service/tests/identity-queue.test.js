'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createIdentityQueue}=require('../src/identity-queue');
const id='11111111-1111-4111-8111-111111111111';
const db={logger:{warn:() => {}},query:() => {throw new Error('Empty queue must not query Aurora');}};
test('empty SQS deliveries never ask for database jobs',async () => {
  const commands=[];
  const queue=createIdentityQueue(db,{identityQueueUrl:'queue'},{client:{send:async cmd => {commands.push(cmd.constructor.name);return {};}}});
  await queue.drain({processJob:() => {throw new Error('No work');}});
  assert.deepEqual(commands,['ReceiveMessageCommand']);
});
test('failed, locked and malformed deliveries are retained; only committed Complete jobs are acknowledged',async () => {
  for (const state of ['Complete','Pending','locked','malformed','failure']) {
    const commands=[],processed=[];
    const client={send:async cmd => {
      commands.push(cmd.constructor.name);
      return cmd.constructor.name==='ReceiveMessageCommand'?{Messages:[{Body:state==='malformed'?'bad':JSON.stringify({jobId:id}),ReceiptHandle:'receipt'}]}:{};
    }};
    const queue=createIdentityQueue(db,{identityQueueUrl:'queue'},{client});
    await queue.drain({processJob:async jobId => {
      processed.push(jobId);
      if (state==='failure') throw new Error('DB unavailable');
      return state==='locked'?null:{state};
    }});
    assert.equal(commands.includes('DeleteMessageCommand'),state==='Complete',state);
    assert.equal(processed.length,state==='malformed'?0:1);
  }
});
test('failed SQS sends retry known jobs locally, with backoff, until completion',async () => {
  let time=0, attempts=0;
  const client={send:async cmd => {if(cmd.constructor.name==='SendMessageCommand')throw new Error('offline');return {};}};
  const queue=createIdentityQueue(db,{identityQueueUrl:'queue'},{client,now:() => time});
  const jobs={processJob:async jobId => {assert.equal(jobId,id);return {state:++attempts===1?'Pending':'Complete'};}};
  await queue.notify(id);await queue.drain(jobs);await queue.drain(jobs);
  assert.equal(attempts,1);
  time=30000;await queue.drain(jobs);await queue.drain(jobs);
  assert.equal(attempts,2);
});
test('without SQS local notifications still process jobs promptly',async () => {
  let processed=0;
  const queue=createIdentityQueue(db,{}, {client:{send:() => {throw new Error('No SQS locally');}}});
  await queue.notify(id);
  await queue.drain({processJob:async () => {processed++;return {state:'Complete'};}});
  assert.equal(processed,1);
});
