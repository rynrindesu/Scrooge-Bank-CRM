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

for (const failure of ['null','Pending','throw']) test(`local ${failure} jobs stop after three attempts and leave SQS polling idle`,async () => {
  let time=0,attempts=0,polls=0;
  const warnings=[];
  const queue=createIdentityQueue({logger:{warn:(...args)=>warnings.push(args)}},{identityQueueUrl:'queue'},
    {now:()=>time,client:{send:async cmd=>{
      if (cmd.constructor.name==='SendMessageCommand') throw new Error('send failed');
      assert.equal(cmd.constructor.name,'ReceiveMessageCommand');polls++;return {};
    }}});
  const jobs={processJob:async jobId=>{
    assert.equal(jobId,id);attempts++;
    if (failure==='throw') throw new Error('database unavailable');
    return failure==='null'?null:{state:'Pending'};
  }};
  await queue.notify(id);
  await queue.drain(jobs);
  // A duplicate failed notification cannot reset this job's attempts/backoff.
  await queue.notify(id);await queue.drain(jobs);assert.equal(attempts,1);
  time=30000;await queue.drain(jobs);
  time=60000;await queue.drain(jobs);
  for (time=65000;time<2*86400000;time+=5000) await queue.drain(jobs);
  assert.equal(attempts,3);assert.ok(polls>30000);
  assert.equal(warnings.filter(([message])=>message.includes('exhausted')).length,1);
});

test('a failed local job does not prevent processing other known jobs',async () => {
  const other='22222222-2222-4222-8222-222222222222',seen=[];
  const queue=createIdentityQueue(db,{}, {client:{}});
  await queue.notify(id);await queue.notify(other);
  await queue.drain({processJob:async jobId=>{seen.push(jobId);if(jobId===id)throw Error('offline');return {state:'Complete'};}});
  assert.deepEqual(seen,[id,other]);
});
