'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createMaintenanceQueue}=require('../src/maintenance-queue');
function fixture({body={version:1,kind:'maintenance'},empty=false,failSend=false,failLease=false,heartbeatMs}={}) {
  const commands=[],warnings=[];
  const client={send:async cmd=>{
    commands.push(cmd);
    if (cmd.constructor.name==='ReceiveMessageCommand') return empty?{}:
      {Messages:[{Body:JSON.stringify(body),ReceiptHandle:'receipt'}]};
    if (failSend && cmd.constructor.name==='SendMessageCommand') throw new Error('offline');
    if (failLease && cmd.constructor.name==='ChangeMessageVisibilityCommand') throw new Error('lease');
    return {};
  }};
  const queue=createMaintenanceQueue({logger:{warn:(...v)=>warnings.push(v)}},
    {maintenanceQueueUrl:'queue'},{client,heartbeatMs});
  return {queue,commands,warnings,names:()=>commands.map(c=>c.constructor.name)};
}
test('empty maintenance queue does not run maintenance or touch the database',async()=>{
  const f=fixture({empty:true});await f.queue.drain(()=>assert.fail('no work'));
  assert.deepEqual(f.names(),['ReceiveMessageCommand']);
});
test('complete work is acknowledged; continuations are published before deletion',async()=>{
  const f=fixture();await f.queue.drain(async kind=>{assert.equal(kind,'maintenance');return 'audit-catchup';});
  assert.deepEqual(f.names(),['ReceiveMessageCommand','SendMessageCommand','DeleteMessageCommand']);
  assert.deepEqual(JSON.parse(f.commands[1].input.MessageBody),{version:1,kind:'audit-catchup'});
});
test('failed work or continuation sends retain the original message for retry',async()=>{
  for (const failSend of [false,true]) {
    const f=fixture({failSend});
    await f.queue.drain(async()=>{if (!failSend) throw new Error('DB down');return 'audit-catchup';});
    assert.ok(!f.names().includes('DeleteMessageCommand'));assert.equal(f.warnings.length,1);
  }
});
test('malformed messages cannot trigger arbitrary work',async()=>{
  for (const body of [null,{version:2,kind:'maintenance'},{version:1,kind:'sql'},
    {version:1,kind:'maintenance',sql:'DELETE'}]) {
    const f=fixture({body});await f.queue.drain(()=>assert.fail('invalid work'));
    assert.ok(!f.names().includes('DeleteMessageCommand'));
  }
});
test('long work extends its lease; a lost lease prevents acknowledgment',async()=>{
  for (const failLease of [false,true]) {
    const f=fixture({failLease,heartbeatMs:5});
    await f.queue.drain(async()=>{await new Promise(resolve=>setTimeout(resolve,25));});
    assert.ok(f.names().includes('ChangeMessageVisibilityCommand'));
    assert.equal(f.names().includes('DeleteMessageCommand'),!failLease);
  }
});
test('failed startup notification is retained in memory and retried without SQL polling',async()=>{
  let attempts=0,received=0;
  const queue=createMaintenanceQueue({logger:{warn:()=>{}}},{maintenanceQueueUrl:'queue'},
    {client:{send:async cmd=>{
      if (cmd.constructor.name==='SendMessageCommand' && ++attempts===1) throw new Error('offline');
      if (cmd.constructor.name==='ReceiveMessageCommand') received++;
      return {};
    }}});
  queue.requestStartup();await assert.rejects(queue.drain(()=>assert.fail('no delivery')),/offline/);
  await queue.drain(()=>assert.fail('no delivery'));await queue.drain(()=>assert.fail('no delivery'));
  assert.equal(attempts,2);assert.equal(received,2);
});
