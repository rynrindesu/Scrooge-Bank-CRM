'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createJobs}=require('../src/jobs');
test('failed Cognito provisioning preserves a retryable job and never logs success',async()=>{
  const writes=[],audits=[];
  const job={job_id:'j',kind:'CREATE',state:'Pending',actor_id:null,payload:{email:'root@example.com',role:'Admin',isRootAdmin:true}};
  const db={query:async(sql,args)=>{writes.push({sql,args});return{rows:[]}},
    withTransaction:async f=>f({query:async()=>({rows:[job]})}),
    writeAudit:async(tx,e)=>audits.push(e),logger:{warn:()=>{}}};
  const jobs=createJobs(db,{provision:async()=>{throw Object.assign(new Error('secret internal response'),{name:'TooManyRequestsException'})}});
  assert.equal(await jobs.processJob('j'),null);
  assert.equal(audits.length,0);assert.equal(writes[0].args[1],'TooManyRequestsException');
  assert.equal(JSON.stringify(writes).includes('secret internal response'),false);
});
test('completed jobs do not create another Cognito account',async()=>{
  let called=false;
  const db={withTransaction:async f=>f({query:async()=>({rows:[{state:'Complete'}]})})};
  const job=await createJobs(db,{provision:async()=>{called=true}}).processJob('j');
  assert.equal(job.state,'Complete');assert.equal(called,false);
});
