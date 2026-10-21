'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorker}=require('../src/worker');
const HOUR=3600000;
const jobId=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(overrides={}) {
  let time=Date.parse('2026-10-20T00:00:00Z');
  const pending=[],continuations=[];
  const calls={sql:0,reconcile:0,imports:0,identity:0,recovery:0,audit:0,warnings:0};
  const dependencies={
    db:{query:async()=>{calls.sql++;},logger:{warn:()=>{calls.warnings++;}}},
    jobs:{drain:async state=>{calls.reconcile++;return {count:0,after:state.after};}},
    identityQueue:{drain:async()=>{calls.identity++;}},
    recoveryAudit:async()=>{calls.recovery++;},
    auditQueue:async()=>{calls.audit++;},
    maintenanceQueue:{drain:async run=>{
      if (!pending.length) return;
      const work=pending.shift();
      const next=await run(typeof work==='string'?work:work.kind,work.reconciliation);
      if (next) {pending.push(next);continuations.push(next);}
    }},
    importer:async()=>{calls.imports++;return {end:new Date(time-300000).toISOString()};},
    now:()=>time,...overrides
  };
  return {worker:createWorker(dependencies),calls,pending,continuations,advance:ms=>{time+=ms;}};
}
test('empty queues cause no DB work over two days, with no hourly or per-task daily timers',async()=>{
  const f=fixture();
  for (let seconds=0;seconds<48*3600;seconds+=5) {await f.worker.tick();f.advance(5000);}
  assert.equal(f.calls.identity,34560);assert.equal(f.calls.recovery,34560);assert.equal(f.calls.audit,34560);
  assert.equal(f.calls.reconcile,0);assert.equal(f.calls.imports,0);assert.equal(f.calls.sql,0);
});
test('one shared maintenance delivery performs reconciliation, catch-up and cleanup',async()=>{
  const f=fixture();f.pending.push('maintenance');await f.worker.tick();
  assert.equal(f.calls.reconcile,1);assert.equal(f.calls.imports,1);assert.equal(f.calls.sql,1);
  f.advance(HOUR);await f.worker.tick();assert.equal(f.calls.imports,1);
  f.advance(24*HOUR);await f.worker.tick();assert.equal(f.calls.imports,1,'no message means no scheduled SQL');
  f.pending.push('maintenance');await f.worker.tick();assert.equal(f.calls.imports,2);
});
test('daily catch-up drains a >24-hour backlog through bounded continuations',async()=>{
  let imports=0,batches=0;
  const f=fixture({jobs:{drain:async()=>({count:++batches<3?10:2,after:jobId(batches*10)})},importer:async()=>{
    imports++;return {end:imports<290?'2026-10-19T00:00:00Z':'2026-10-19T23:55:00Z'};
  }});
  f.pending.push('maintenance');
  for (let tick=0;tick<60 && f.pending.length;tick++) await f.worker.tick();
  assert.equal(imports,290);assert.equal(batches,3);assert.equal(f.calls.sql,1);
  assert.ok(f.continuations.length>24);assert.equal(f.pending.length,0);
});
test('a moving real clock does not keep a caught-up maintenance queue alive',async()=>{
  let time=Date.parse('2026-10-20T00:00:00Z'),imports=0;
  const f=fixture({now:()=>time,importer:async()=>{
    imports++;
    const end=new Date(time-300000).toISOString();
    time+=150; // Network/transaction duration after choosing the import horizon.
    return {end};
  }});
  f.pending.push('maintenance');await f.worker.tick();
  assert.equal(imports,1);assert.deepEqual(f.pending,[]);assert.deepEqual(f.continuations,[]);
  time+=3600000;await f.worker.tick();assert.equal(imports,1,'idle queues must stay idle');
});
test('reconciliation continues when more than 1000 jobs need recovery',async()=>{
  let batches=0;const scans=[];
  const f=fixture({jobs:{drain:async state=>{
    scans.push(state);return {count:++batches<=100?10:0,after:jobId(batches*10)};
  }}});
  f.pending.push('maintenance');await f.worker.tick();
  assert.deepEqual(f.pending,[{kind:'maintenance',reconciliation:{before:scans[0].before,after:jobId(1000)}}]);
  f.advance(HOUR);await f.worker.tick();
  assert.equal(batches,101);assert.equal(f.pending.length,0);
  assert.equal(scans[100].before,scans[0].before,'continuations keep the original cutoff');
  assert.equal(scans[100].after,jobId(1000));
});
test('busy or failed importer rejects maintenance so its queue delivery can retry',async()=>{
  for (const importer of [async()=>({busy:true}),async()=>{throw new Error('offline');}]) {
    let rejected=false;
    const f=fixture({importer,maintenanceQueue:{drain:async run=>{
      await assert.rejects(run('maintenance'));rejected=true;
    }}});
    await f.worker.tick();assert.ok(rejected);
  }
});
test('a queue outage does not stop the other queues',async()=>{
  const f=fixture({identityQueue:{drain:async()=>{throw new Error('offline');}}});
  f.pending.push('maintenance');await f.worker.tick();
  assert.equal(f.calls.recovery,1);assert.equal(f.calls.audit,1);assert.equal(f.calls.reconcile,1);
  assert.equal(f.calls.imports,1);assert.equal(f.calls.sql,1);assert.equal(f.calls.warnings,1);
});
test('ticks cannot overlap and shutdown prevents further work',async()=>{
  let release,recoveryCalls=0;
  const f=fixture({recoveryAudit:()=>{recoveryCalls++;return new Promise(resolve=>{release=resolve;});}});
  const running=f.worker.tick();assert.equal(f.worker.isBusy(),true);
  await f.worker.tick();assert.equal(recoveryCalls,1);
  f.worker.stop();release();await running;assert.equal(f.worker.isBusy(),false);
  await f.worker.tick();assert.equal(recoveryCalls,1);
});
test('CloudTrail can be disabled independently of identity, recovery and cleanup',async()=>{
  const f=fixture({cloudtrailEnabled:false});f.pending.push('maintenance');await f.worker.tick();
  assert.equal(f.calls.imports,0);assert.equal(f.calls.audit,0);assert.equal(f.calls.identity,1);
  assert.equal(f.calls.recovery,1);assert.equal(f.calls.reconcile,1);assert.equal(f.calls.sql,1);
});
test('local mode without queues keeps startup/daily fallback',async()=>{
  const f=fixture({maintenanceQueue:null});await f.worker.tick();
  f.advance(24*HOUR-1);await f.worker.tick();assert.equal(f.calls.reconcile,1);
  f.advance(1);await f.worker.tick();assert.equal(f.calls.reconcile,2);assert.equal(f.calls.imports,2);
});

test('local continuations retain their scan and a later daily run starts a fresh scan',async()=>{
  let batches=0;const scans=[];
  const f=fixture({maintenanceQueue:null,jobs:{drain:async state=>{
    scans.push(state);return {count:++batches<=100?10:0,after:jobId(batches*10)};
  }}});
  await f.worker.tick();f.advance(5000);await f.worker.tick();
  assert.equal(scans.length,101);
  assert.deepEqual(scans[100],{before:scans[0].before,after:jobId(1000)});
  f.advance(24*HOUR);await f.worker.tick();
  assert.equal(scans[101].after,null);
  assert.notEqual(scans[101].before,scans[0].before);
});
