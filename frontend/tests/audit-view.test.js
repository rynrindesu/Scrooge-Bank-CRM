import test from 'node:test';
import assert from 'node:assert/strict';
import {auditQuery,auditSummary,auditOutcome,parsedValue,displayValue,AUDIT_SOURCES,auditActorLabel,auditTargetLabel} from '../src/api/audit-view.js';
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

const USER_ID='11111111-1111-4111-8111-111111111111';
test('user-service labels are unchanged (IDT-125)',()=>{
    assert.equal(auditActorLabel({actorId:USER_ID,actorName:'Ann Lee'}),'Ann Lee');
    assert.equal(auditActorLabel({actorId:USER_ID,actorName:null}),'Unmapped actor');
    assert.equal(auditActorLabel({actorId:'unknown:x'}),'Unknown actor');
    assert.equal(auditActorLabel({actorId:'system:auth'}),'System');
    for(const [targetId,label] of [['audit:list','Audit trail'],['users:list','User directory'],['auth:unknown','Authentication event'],[USER_ID,'User record']])
        assert.equal(auditTargetLabel({targetId,targetName:null}),label);
    assert.equal(auditTargetLabel({targetId:USER_ID,targetName:'Ann Lee'}),'Ann Lee');
});
test('client and onboarding records have no names, so actors are labelled by kind of ID (IDT-125)',()=>{
    assert.deepEqual(Object.keys(AUDIT_SOURCES),['users','clients','documents']);
    for(const source of ['clients','documents']){
        assert.equal(auditActorLabel({actorId:USER_ID,actorName:null},source),'CRM user');
        assert.equal(auditActorLabel({actorId:'system:extraction',actorName:null},source),'System');
        assert.equal(auditActorLabel({actorId:'5r1lmabc2def',actorName:null},source),'Internal service');
        assert.equal(auditTargetLabel({targetId:'audit:list',targetName:null},source),'Audit trail');
    }
    assert.equal(auditTargetLabel({targetId:'clients:list',targetName:null},'clients'),'Client list');
    assert.equal(auditTargetLabel({targetId:USER_ID,targetName:null},'clients'),'Client or account record');
    assert.equal(auditTargetLabel({targetId:'onboarding_jobs:list',targetName:null},'documents'),'Onboarding job list');
    assert.equal(auditTargetLabel({targetId:USER_ID,targetName:null},'documents'),'Onboarding job');
    // An auth:-style ID only means an authentication event in user-service.
    assert.equal(auditTargetLabel({targetId:'auth:x',targetName:null},'clients'),'Client or account record');
});
