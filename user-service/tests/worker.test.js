'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorker}=require('../src/worker');
const HOUR=3600000;
function fixture(overrides={}) {
  let time=Date.parse('2026-10-20T00:00:00Z');
  const calls={sql:0,reconcile:0,imports:0,identity:0,recovery:0,warnings:0};
  const dependencies={
    db:{query:async () => {calls.sql++;},logger:{warn:() => {calls.warnings++;}}},
    jobs:{drain:async () => {calls.reconcile++;return 0;}},
    identityQueue:{drain:async () => {calls.identity++;}},
    recoveryAudit:async () => {calls.recovery++;},
    importer:async () => {calls.imports++;return {end:new Date(time-300000).toISOString()};},
    now:() => time,...overrides
  };
  return {worker:createWorker(dependencies),calls,advance:ms => {time+=ms;}};
}
test('empty queues cause no DB polling between scheduled passes, including the 15-minute pause window',async () => {
  const f=fixture();
  await f.worker.tick();
  for (let seconds=5;seconds<3600;seconds+=5) {f.advance(5000);await f.worker.tick();}
  assert.equal(f.calls.identity,720);
  assert.equal(f.calls.recovery,720);
  assert.equal(f.calls.reconcile,1);
  assert.equal(f.calls.imports,1);
  assert.equal(f.calls.sql,1);
  f.advance(5000);await f.worker.tick();
  assert.equal(f.calls.reconcile,2);
  assert.equal(f.calls.imports,2);
  assert.equal(f.calls.sql,1,'cleanup runs daily, not hourly');
  f.advance(24*HOUR);await f.worker.tick();
  assert.equal(f.calls.sql,2);
});
test('hourly import catches up multiple cursor windows and reconciles more than ten lost jobs',async () => {
  let imports=0,batches=0;
  const f=fixture({jobs:{drain:async () => ++batches<3 ? 10 : 2},importer:async () => {
    imports++;
    return {end:imports<7?'2026-10-19T23:00:00Z':'2026-10-19T23:55:00Z'};
  }});
  await f.worker.tick();
  assert.equal(imports,7);assert.equal(batches,3);
});
test('queue failures do not stop recovery, reconciliation, import or cleanup',async () => {
  const f=fixture({identityQueue:{drain:async () => {throw new Error('offline');}}});
  await f.worker.tick();
  assert.equal(f.calls.recovery,1);assert.equal(f.calls.reconcile,1);
  assert.equal(f.calls.imports,1);assert.equal(f.calls.sql,1);assert.equal(f.calls.warnings,1);
});
test('ticks cannot overlap and shutdown prevents further work',async () => {
  let release, recoveryCalls=0;
  const f=fixture({recoveryAudit:() => {recoveryCalls++;return new Promise(resolve => {release=resolve;});}});
  const running=f.worker.tick();
  assert.equal(f.worker.isBusy(),true);
  await f.worker.tick();assert.equal(recoveryCalls,1);
  f.worker.stop();release();await running;
  assert.equal(f.worker.isBusy(),false);
  await f.worker.tick();assert.equal(recoveryCalls,1);
});
test('CloudTrail can stay disabled without disabling identity or recovery processing',async () => {
  const f=fixture({cloudtrailEnabled:false});await f.worker.tick();
  assert.equal(f.calls.imports,0);assert.equal(f.calls.identity,1);assert.equal(f.calls.recovery,1);
});
