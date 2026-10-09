'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalized}=require('../src/cloudtrail');
const cfg={poolId:'ap-southeast-1_test',clientId:'web',domain:'https://crm.auth.ap-southeast-1.amazoncognito.com'};
const event={eventSource:'cognito-idp.amazonaws.com',eventName:'CognitoAuthentication',
  eventID:'11111111-1111-4111-8111-111111111111',eventTime:'2026-10-09T04:00:00Z',
  additionalEventData:{userPoolId:cfg.poolId,sub:'22222222-2222-4222-8222-222222222222'},errorCode:'NotAuthorizedException',
  requestParameters:{password:'must-not-leak',code:'123456'}};
test('CloudTrail normalization captures failure and strips raw request data',()=>{
  const out=normalized(event,cfg);
  assert.equal(out.result,'Failure');assert.equal(out.sub,event.additionalEventData.sub);
  assert.equal(JSON.stringify(out).includes('must-not-leak'),false);assert.equal(JSON.stringify(out).includes('123456'),false);
});
test('events from another user pool and malformed event IDs are ignored',()=>{
  assert.equal(normalized({...event,additionalEventData:{userPoolId:'another-pool'}},cfg),null);
  assert.equal(normalized({...event,eventID:'bad'},cfg),null);
});
test('absence of error is recorded as observed, not proof of completed MFA',()=>{
  assert.equal(normalized({...event,errorCode:undefined},cfg).result,'Observed');
});
