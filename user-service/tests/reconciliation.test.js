'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createJobs}=require('../src/jobs');
const {createWorker}=require('../src/worker');
const DAY=86400000;
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

// A virtual clock makes slow Cognito failures cross the old 30-second retry
// window without making the regression suite take minutes. Real SQL selection
// and locking are also exercised by reconciliation.integration.js.
function fixture(count,{locked=0,delay=3100,local=false}={}) {
  let clock=Date.parse('2026-10-21T00:00:00.000Z'),attempts=0,queries=0;
  const rows=Array.from({length:count},(_,i)=>({job_id:id(i+1),user_id:id(i+1),
    kind:'DISABLE',state:'Pending',attempts:1,created_at:clock-DAY,updated_at:clock-DAY}));
  const locks=new Set(rows.slice(0,locked).map(row=>row.job_id));
  const eligible=(row,before)=>row.created_at<before && (row.attempts===0 || row.updated_at<before-30000);
  const tx={query:async(sql,args)=>{
    if(sql.includes('FROM identity_job')){
      const row=rows.find(row=>row.job_id===args[0]);
      return {rows:row && !locks.has(row.job_id) && (!args[1] || eligible(row,Date.parse(args[1])))?[row]:[]};
    }
    if(sql.includes('FROM "user"'))return {rows:[{user_id:args[0],cognito_username:args[0]}]};
    throw new Error('Unexpected transactional SQL');
  }};
  const db={logger:{warn(){}},withTransaction:async run=>run(tx),query:async(sql,args)=>{
    queries++;
    if(sql.startsWith('SELECT job_id')){
      const before=args?.[0]?Date.parse(args[0]):clock,after=args?.[1];
      return {rows:rows.filter(row=>row.state==='Pending' && eligible(row,before) && (!after || row.job_id>after))
        .sort(sql.includes('ORDER BY job_id')?(a,b)=>a.job_id.localeCompare(b.job_id):(a,b)=>a.updated_at-b.updated_at)
        .slice(0,10).map(row=>({job_id:row.job_id}))};
    }
    if(sql.startsWith('UPDATE identity_job')){
      const row=rows.find(row=>row.job_id===args[0]);row.attempts++;row.updated_at=clock;return {rows:[]};
    }
    if(sql.startsWith('DELETE FROM auth_rate_limit'))return {rows:[]};
    throw new Error('Unexpected SQL');
  }};
  const jobs=createJobs(db,{disable:async()=>{
    attempts++;clock+=delay;throw new Error('Persistent Cognito failure');
  }});
  const pending=[],continuations=[];
  const worker=createWorker({db,jobs,identityQueue:{drain:async()=>{}},recoveryAudit:async()=>{},auditQueue:async()=>{},
    maintenanceQueue:local?null:{drain:async run=>{
      if(!pending.length)return;
      const work=pending.shift(),next=await run(work.kind,work.reconciliation);
      if(next){pending.push(next);continuations.push(next);}
    }},importer:async()=>({end:new Date(clock-300000).toISOString()}),now:()=>clock});
  return {worker,rows,locks,pending,continuations,start:()=>pending.push({kind:'maintenance',
    reconciliation:{before:new Date(clock).toISOString(),after:null}}),advance:ms=>{clock+=ms;},
    attempts:()=>attempts,queries:()=>queries};
}

test('twenty slow permanent failures finish once, stay idle, and retry in the next daily run',async()=>{
  const f=fixture(20);f.start();await f.worker.tick();
  assert.equal(f.attempts(),20);assert.equal(f.pending.length,0);assert.equal(f.continuations.length,0);
  const queries=f.queries();
  for(let tick=0;tick<360;tick++){f.advance(5000);await f.worker.tick();}
  assert.equal(f.queries(),queries,'empty queue must not resume failed job polling');
  f.advance(DAY);f.start();await f.worker.tick();
  assert.equal(f.attempts(),40);assert.equal(f.pending.length,0);
  assert.ok(f.rows.every(row=>row.state==='Pending' && row.attempts===3));
});

test('more than 1000 slow failures advance across deliveries without restarting the scan',async()=>{
  const f=fixture(1005);f.start();await f.worker.tick();
  assert.equal(f.attempts(),1000);assert.equal(f.pending.length,1);
  assert.equal(f.pending[0].reconciliation.after,id(1000));
  f.advance(5000);await f.worker.tick();
  assert.equal(f.attempts(),1005);assert.equal(f.pending.length,0);
  assert.ok(f.rows.every(row=>row.attempts===2));
});

test('locked rows cannot trap the scan and can be retried by a later run',async()=>{
  const f=fixture(20,{locked:20});f.start();await f.worker.tick();
  assert.equal(f.pending.length,0);assert.equal(f.attempts(),0);
  assert.ok(f.queries()<10,'must move past locked rows, not issue 100 batches');
  f.locks.clear();f.advance(DAY);f.start();await f.worker.tick();
  assert.equal(f.attempts(),20);assert.equal(f.pending.length,0);
});

test('local daily recovery also finishes a failed backlog and stays idle between runs',async()=>{
  const f=fixture(1005,{local:true});await f.worker.tick();
  assert.equal(f.attempts(),1000);f.advance(5000);await f.worker.tick();
  assert.equal(f.attempts(),1005);
  const queries=f.queries();f.advance(3600000);await f.worker.tick();assert.equal(f.queries(),queries);
  f.advance(DAY);await f.worker.tick();f.advance(5000);await f.worker.tick();
  assert.equal(f.attempts(),2010);
});
