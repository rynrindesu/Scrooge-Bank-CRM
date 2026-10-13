import test from 'node:test';
import assert from 'node:assert/strict';
import {auditQuery,auditSummary,auditOutcome,parsedValue,displayValue} from '../src/api/audit-view.js';
test('authentication outcomes remain distinct from CRUD Create and unknown outcomes',()=>{
    const entry={action:'Create',afterValue:JSON.stringify({event:'COGNITO_AUTH_EVENT',operation:'Mfa_POST',result:'Observed'})};
    assert.equal(auditSummary(entry),'Mfa_POST');assert.equal(auditOutcome(entry),'Outcome unconfirmed');
    assert.equal(auditOutcome({...entry,afterValue:'{"result":"Failure"}'}),'Failure');
    assert.equal(auditOutcome({...entry,afterValue:'{}'}),null);
    assert.equal(auditSummary({action:'Update',attributeName:'disabledReason'}),'Updated disabled reason');
});
test('date filtering includes the whole local end date and encodes exact IDs and cursor',()=>{
    const q=new URLSearchParams(auditQuery({actorId:' actor&test ',from:'2026-10-09',to:'2026-10-09'},'cursor-value'));
    assert.equal(q.get('actorId'),'actor&test');assert.equal(q.get('cursor'),'cursor-value');
    assert.equal(q.get('from'),new Date('2026-10-09T00:00:00').toISOString());
    assert.equal(q.get('to'),new Date('2026-10-10T00:00:00').toISOString());
});
test('recorded values preserve plain text and JSON without fabricating missing values',()=>{
    assert.equal(displayValue(parsedValue(null)),'—');
    assert.equal(displayValue(parsedValue('<script>example</script>')),'<script>example</script>');
    assert.equal(displayValue(parsedValue('false')),'false');
    assert.equal(displayValue(parsedValue('{"event":"LOGIN"}')),'{\n  "event": "LOGIN"\n}');
});
