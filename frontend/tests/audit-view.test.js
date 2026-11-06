import test from 'node:test';
import assert from 'node:assert/strict';
import {auditQuery,auditSummary,auditOutcome,ingestionTarget,ingestionDetails,transactionReadTarget,parsedValue,displayValue,readDescription} from '../src/api/audit-view.js';
test('authentication outcomes remain distinct from CRUD Create and unknown outcomes',()=>{
    const entry={crudAction:'Create',afterValue:JSON.stringify({event:'COGNITO_AUTH_EVENT',operation:'Mfa_POST',result:'Observed'})};
    assert.equal(auditSummary(entry),'Mfa_POST');assert.equal(auditOutcome(entry),'Outcome unconfirmed');
    assert.equal(auditOutcome({...entry,afterValue:'{"result":"Failure"}'}),'Failure');
    assert.equal(auditOutcome({...entry,afterValue:'{}'}),null);
    assert.equal(auditSummary({crudAction:'Update',attributeName:'disabledReason'}),'Updated disabled reason');
});
test('authentication event names and outcomes are shown for user-service rows only',()=>{
    const afterValue=JSON.stringify({event:'COGNITO_AUTH_EVENT',operation:'SignIn',result:'Failure'});
    assert.equal(auditSummary({crudAction:'Create',afterValue,service:'users'}),'SignIn');
    assert.equal(auditOutcome({crudAction:'Create',afterValue,service:'users'}),'Failure');
    assert.equal(auditSummary({crudAction:'Create',afterValue,service:'clients'}),'Event recorded');
    assert.equal(auditOutcome({crudAction:'Create',afterValue,service:'clients'}),null);
    const read=JSON.stringify({resource:'audit_log',filters:{},resultCount:0});
    assert.equal(auditSummary({crudAction:'Read',afterValue:read,service:'transactions'}),'Audit records viewed');
});
test('filters use the shared names, preserve exact text, and encode page numbers',()=>{
    const q=new URLSearchParams(auditQuery({crudAction:'Update',agentId:' actor&test ',entityId:'target-1',attributeName:'email',includeAuditReads:true},2));
    assert.deepEqual(Object.fromEntries(q),{
        page:'2',pageSize:'25',crudAction:'Update',agentId:' actor&test ',entityId:'target-1',attributeName:'email',includeAuditReads:'true',includeListReads:'false',
    });
});
test('omitted filters start at page one and use the server audit-read exclusion default',()=>{
    assert.deepEqual(Object.fromEntries(new URLSearchParams(auditQuery({}))),{page:'1',pageSize:'25',includeListReads:'false'});
    assert.deepEqual(Object.fromEntries(new URLSearchParams(auditQuery({crudAction:'',agentId:'',entityId:'',attributeName:'',includeAuditReads:false}))),{page:'1',pageSize:'25',includeListReads:'false'});
});
test('list reads can be included independently of audit trail reads',()=>{
    const query=new URLSearchParams(auditQuery({includeListReads:true,includeAuditReads:false}));
    assert.equal(query.get('includeListReads'),'true');
    assert.equal(query.has('includeAuditReads'),false);
});

test('directory descriptions identify what was read without guessing historical user roles',()=>{
    const row=(service,entityId,details)=>({service,entityId,crudAction:'Read',afterValue:JSON.stringify(details)});
    const cases=[
        [row('users','users:list',null),'Viewed user directory','User directory'],
        [row('users','users:list',{role:'Admin'}),'Viewed Admin directory','Admin directory'],
        [row('users','users:list',{role:'Agent'}),'Viewed Agent directory','Agent directory'],
        [row('clients','clients:list',null),'Viewed client directory','Client directory'],
        [row('clients','client-id',{entityType:'AccountList'}),"Viewed a client's accounts",'Account list'],
        [row('scoring','churn-scores:list',null),'Viewed churn score list','Churn score list'],
        [row('interactions','admin-interactions',null),'Viewed interaction directory','Interaction directory'],
        [row('interactions','client-id',{resource:'task'}),"Viewed a client's tasks",'Task list'],
        [row('interactions','client-id',{resource:'interaction'}),"Viewed a client's interactions",'Interaction list'],
        [row('interactions','client-id',{resource:'client_goal'}),"Viewed a client's goals",'Goal list'],
        [row('clients','client-id',{resource:'client-profile'}),'Viewed client profile','Client profile'],
        [row('users','b60c8380-f51e-462b-9d7f-cf87f88cfaca',null),'Viewed user profile','User profile'],
    ];
    for(const [entry,summary,target] of cases){
        assert.equal(auditSummary(entry),summary);assert.equal(readDescription(entry)?.target,target);
        assert.equal(readDescription({...entry,crudAction:'Create'}),null,'mutations cannot become list reads');
    }
    assert.equal(readDescription(row('users','users:list',{role:'Other'}))?.summary,'Viewed user directory');
    assert.equal(readDescription(row('clients','client-id',null)),null,'legacy account replays and profile reads are indistinguishable');
    assert.equal(readDescription(row('users','client-id',{resource:'task'})),null,'resource tags belong to their own service');
    for(const value of [null,'{broken','false','[]','"hello"']){
        assert.equal(readDescription({service:'clients',crudAction:'Read',entityId:'unknown',afterValue:value}),null);
    }
    assert.equal(readDescription(row('users','b60c8380-f51e-462b-9d7f-cf87f88cfaca',{resource:'audit_log'})),null);
    assert.equal(auditSummary(row('users','users:list',{resource:'audit_log'})),'Audit records viewed');
});
test('date filtering includes the whole final local day using inclusive microsecond bounds',t=>{
    const original=process.env.TZ;
    process.env.TZ='Asia/Singapore';
    t.after(()=>{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;});
    const q=new URLSearchParams(auditQuery({from:'2026-10-09',to:'2026-10-09'}));
    assert.equal(q.get('from'),new Date('2026-10-09T00:00:00').toISOString());
    assert.equal(q.get('from'),'2026-10-08T16:00:00.000Z');
    assert.equal(q.get('to'),'2026-10-09T15:59:59.999999Z');
});
test('whole-day bounds follow calendar days across daylight-saving changes',t=>{
    const original=process.env.TZ;
    process.env.TZ='America/New_York';
    t.after(()=>{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;});
    const q=new URLSearchParams(auditQuery({from:'2026-03-08',to:'2026-03-08'}));
    assert.equal(q.get('from'),'2026-03-08T05:00:00.000Z');
    assert.equal(q.get('to'),'2026-03-09T03:59:59.999999Z');
});
test('summaries consume crudAction and recognize shared audit-read metadata',()=>{
    assert.equal(auditSummary({crudAction:'Create',afterValue:'{"userId":"user-1","role":"Agent"}'}),'Agent account created');
    assert.equal(auditSummary({crudAction:'Delete'}),'Record deleted');
    assert.equal(auditSummary({crudAction:'Read',afterValue:'{"resource":"audit_log","resultCount":0}'}),'Audit records viewed');
});
test('recorded values preserve plain text and JSON without fabricating missing values',()=>{
    assert.equal(displayValue(parsedValue(null)),'—');
    assert.equal(displayValue(parsedValue('<script>example</script>')),'<script>example</script>');
    assert.equal(displayValue(parsedValue('false')),'false');
    assert.equal(displayValue(parsedValue('{"event":"LOGIN"}')),'{\n  "event": "LOGIN"\n}');
});

const batch=(over={})=>({crudAction:'Create',service:'transactions',entityId:'b1',afterValue:JSON.stringify({sourceFile:'raw/a.csv',status:'Successful',recordsProcessed:4,recordsAccepted:4,recordsRejected:0,errorMessage:null,rejections:[],rejectionsTruncated:false,...over})});
test('transaction-service ingestion batches say how the run went, in the list',()=>{
    assert.equal(auditSummary(batch()),'Ingestion successful: 4 of 4 accepted');
    assert.equal(auditOutcome(batch()),null,'the summary already says it');
    assert.equal(ingestionTarget(batch()),'Ingestion batch');
    const partial=batch({status:'PartiallySuccessful',recordsAccepted:2,recordsRejected:2});
    assert.equal(auditSummary(partial),'Ingestion partially successful: 2 of 4 accepted, 2 rejected');
    assert.equal(auditOutcome(partial),null);
    const failed=batch({status:'Failed',recordsProcessed:0,recordsAccepted:0,errorMessage:'SFTP connection failed'});
    assert.equal(auditSummary(failed),'Ingestion failed: SFTP connection failed');
    assert.equal(auditOutcome(failed),null);
});
test('a manual ingestion request is labelled as a request',()=>{
    const entry={crudAction:'Create',service:'transactions',entityId:'r1',afterValue:JSON.stringify({action:'IngestionRequested',triggeredBy:'Admin'})};
    assert.equal(auditSummary(entry),'Ingestion run requested');
    assert.equal(ingestionTarget(entry),'Ingestion request');
});
test('the ingestion wording never reaches other services or other transaction rows',()=>{
    for(const service of ['users','clients','scoring','interactions','documents',undefined]){
        const entry={...batch(),service};
        assert.equal(auditSummary(entry),'Event recorded',String(service));
        assert.equal(ingestionTarget(entry),null);
    }
    assert.equal(auditSummary({...batch(),crudAction:'Read'}),'Records viewed');
    assert.equal(auditSummary({crudAction:'Create',service:'transactions',afterValue:'{"status":"Active"}'}),'Event recorded');
    assert.equal(auditSummary({crudAction:'Create',service:'transactions',afterValue:'not json'}),'Event recorded');
    assert.equal(auditSummary({crudAction:'Create',service:'transactions',afterValue:null}),'Event recorded');
    assert.equal(auditOutcome({...batch(),service:'clients'}),null);
});

test('ingestion details are shaped for the detail window, and only for ingestion rows',()=>{
    const rejections=[{row:3,transactionId:null,accountId:null,reasons:['row: expected 7 fields but found 5']}];
    const d=ingestionDetails(batch({status:'PartiallySuccessful',recordsAccepted:3,recordsRejected:1,startTime:'2026-10-29T01:06:38.000Z',endTime:'2026-10-29T01:06:41.400Z',rejections,rejectionsTruncated:true}));
    assert.deepEqual(d,{kind:'batch',file:'raw/a.csv',status:'Partially successful',startTime:'2026-10-29T01:06:38.000Z',endTime:'2026-10-29T01:06:41.400Z',seconds:3,processed:4,accepted:3,rejected:1,error:null,rejections,truncated:true});
    const old=ingestionDetails(batch({rejections:undefined,rejectionsTruncated:undefined}));
    assert.deepEqual([old.rejections,old.truncated,old.seconds],[[],false,null],'rows written before the rejection list existed still open');
    assert.deepEqual(ingestionDetails({crudAction:'Create',service:'transactions',afterValue:JSON.stringify({action:'IngestionRequested',triggeredBy:'Admin'})}),{kind:'request',triggeredBy:'Admin'});
    for(const service of ['users','clients',undefined]) assert.equal(ingestionDetails({...batch(),service}),null);
    assert.equal(ingestionDetails({...batch(),crudAction:'Read'}),null);
    assert.equal(ingestionDetails({crudAction:'Create',service:'transactions',afterValue:'x'}),null);
});

const read=(entityId,resource,service='transactions')=>({crudAction:'Read',service,entityId,afterValue:resource?JSON.stringify({resource}):null});
test('transaction-service reads say what was read',()=>{
    const cases=[['c1','client-transactions',"Viewed a client's transactions",'Client'],['c1','client-transactions-summary',"Viewed a client's transaction summary",'Client'],
        ['a1','account-transactions',"Viewed an account's transactions",'Account'],['t1','transaction','Viewed a transaction','Transaction'],['b1','ingestion-batch','Viewed an ingestion batch','Ingestion batch'],
        ['transactions:list',null,'Viewed all transactions','Transaction list'],['ingestion-batches:list',null,'Viewed ingestion history','Ingestion history'],['transactions:signals',null,'Scoring read transaction signals','Transaction signals']];
    for(const [id,resource,summary,target] of cases){
        assert.equal(auditSummary(read(id,resource)),summary,id);
        assert.equal(transactionReadTarget(read(id,resource)),target,id);
    }
    assert.equal(auditSummary(read('c1',null)),'Records viewed','rows written before the tag existed keep the old wording');
    assert.equal(transactionReadTarget(read('c1',null)),null);
});
test('the transaction read wording never reaches other services, other actions or the audit trail',()=>{
    for(const service of ['users','clients','scoring','interactions','documents',undefined]){
        assert.equal(auditSummary({...read('c1','client-transactions'),service}),'Records viewed',String(service));
        assert.equal(transactionReadTarget({...read('transactions:list',null),service}),null);
    }
    assert.equal(auditSummary({...read('c1','client-transactions'),crudAction:'Create'}),'Event recorded');
    assert.equal(auditSummary(read('audit_log','audit_log')),'Audit records viewed');
    assert.equal(transactionReadTarget(read('audit_log','audit_log')),null);
    for(const odd of ['constructor','__proto__','toString','unknown']) assert.equal(auditSummary(read('x',odd)),'Records viewed',odd);
});

test('documents-service rows get readable events and targets',async()=>{
    const {onboardingTarget}=await import('../src/api/audit-view.js');
    const row=(fields)=>({service:'documents',entityId:'b60c8380-f51e-462b-9d7f-cf87f88cfaca',...fields});
    const cases=[
        [row({crudAction:'Read',entityId:'onboarding_jobs:list'}),'Viewed the onboarding queue','Onboarding queue'],
        [row({crudAction:'Read'}),'Viewed an onboarding job','Onboarding job'],
        [row({crudAction:'Read',afterValue:'{"document":"viewed","side":"back"}'}),'Viewed the uploaded document (back)','Onboarding job'],
        [row({crudAction:'Create',afterValue:'{"docType":"NRIC"}'}),'Onboarding started (NRIC)','Onboarding job'],
        [row({crudAction:'Update',attributeName:'status',afterValue:'ExtractionReady'}),'Extraction ready for review','Onboarding job'],
        [row({crudAction:'Update',attributeName:'status',afterValue:'{"status":"Discarded","discardedReason":"dup"}'}),'Onboarding job discarded','Onboarding job'],
        [row({crudAction:'Update',attributeName:'extraction',afterValue:'{"confidenceScore":99.87}'}),'Document extracted (99.87% confidence)','Onboarding job'],
        [row({crudAction:'Update',attributeName:'confirmation',afterValue:'{"outcome":"ClientCreated"}'}),'Client created from onboarding','Onboarding job'],
        [row({crudAction:'Update',attributeName:'confirmation',afterValue:'{"outcome":"Rejected","reason":"Check the highlighted fields."}'}),'Confirmation rejected: Check the highlighted fields.','Onboarding job'],
        [row({crudAction:'Update',attributeName:'dateOfBirth',afterValue:'****-**-**'}),'Agent corrected date of birth','Onboarding job'],
    ];
    for(const [entry,summary,target] of cases){
        assert.equal(auditSummary(entry),summary,summary);assert.equal(onboardingTarget(entry),target,summary);
    }
    // Other services' rows are untouched.
    assert.equal(onboardingTarget({service:'interactions',crudAction:'Read',entityId:'x'}),null);
});
test('P15-03: Changed field suggestions follow the chosen service',async()=>{
    const {auditFieldSuggestions,AUDIT_FIELDS}=await import('../src/api/audit-view.js');
    assert.ok(auditFieldSuggestions('clients').includes('address'));
    assert.ok(auditFieldSuggestions('users').includes('disabledReason'));
    assert.ok(!auditFieldSuggestions('users').includes('address'));
    assert.deepEqual(auditFieldSuggestions('transactions'),[]);
    const all=auditFieldSuggestions('');
    assert.equal(all.length,new Set(all).size);
    for(const names of Object.values(AUDIT_FIELDS))for(const name of names)assert.ok(all.includes(name));
});
