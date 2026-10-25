import test from 'node:test';
import assert from 'node:assert/strict';
import {auditQuery,auditSummary,auditOutcome,parsedValue,displayValue} from '../src/api/audit-view.js';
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
        page:'2',pageSize:'20',crudAction:'Update',agentId:' actor&test ',entityId:'target-1',attributeName:'email',includeAuditReads:'true',
    });
});
test('omitted filters start at page one and use the server audit-read exclusion default',()=>{
    assert.deepEqual(Object.fromEntries(new URLSearchParams(auditQuery({}))),{page:'1',pageSize:'20'});
    assert.deepEqual(Object.fromEntries(new URLSearchParams(auditQuery({crudAction:'',agentId:'',entityId:'',attributeName:'',includeAuditReads:false}))),{page:'1',pageSize:'20'});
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
