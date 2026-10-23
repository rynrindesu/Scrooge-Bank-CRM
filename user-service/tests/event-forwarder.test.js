'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {normalized,AUTH_EVENTS}=require('../src/cloudtrail-event');
// Exercise the actual inline Lambda source, rather than a second implementation.
const template=fs.readFileSync(path.join(__dirname,'../../infrastructure/services/user-service.yaml'),'utf8').replace(/\r\n/g,'\n');
const code=template.split('        ZipFile: |\n')[1].split('\n  AuthAuditInvokeConfig:')[0]
  .split('\n').map(line=>line.replace(/^          /,'')).join('\n');
const cfg={region:'ap-southeast-1',poolId:'ap-southeast-1_test',clientId:'web',
  domain:'https://crm.auth.ap-southeast-1.amazoncognito.com'};
const raw={eventID:'11111111-1111-4111-8111-111111111111',eventTime:'2026-10-19T12:00:00Z',
  eventName:'ChangePassword',eventType:'AwsApiCall',eventSource:'cognito-idp.amazonaws.com',awsRegion:cfg.region,
  additionalEventData:{userPoolId:cfg.poolId,sub:'22222222-2222-4222-8222-222222222222',responseParameters:{status:200}}};
function fixture({failSend=false}={}) {
  const messages=[];
  const context={exports:{},URL,AbortSignal,process:{env:{AUTH_EVENTS:[...AUTH_EVENTS].join(','),
    ACCOUNT_ID:'123456789012',AWS_REGION:cfg.region,POOL_ID:cfg.poolId,CLIENT_ID:cfg.clientId,
    DOMAIN:cfg.domain,QUEUE_URL:'queue'}},require:name=>{
      assert.equal(name,'@aws-sdk/client-sqs');
      return {SQSClient:class{async send(cmd){if(failSend)throw new Error('offline');messages.push(JSON.parse(cmd.input.MessageBody));}},
        SendMessageCommand:class{constructor(input){this.input=input;}}};
    }};
  vm.runInNewContext(code,context);
  const envelope=(detail,changes={})=>({source:'aws.cognito-idp',account:'123456789012',region:cfg.region,
    'detail-type':detail.eventType==='AwsServiceEvent'?'AWS Service Event via CloudTrail':'AWS API Call via CloudTrail',detail,...changes});
  return {messages,send:(detail,changes)=>context.exports.handler(envelope(detail,changes))};
}
test('forwarder allowlist and worker normalization cover the same event names',()=>{
  const declared=template.match(/AUTH_EVENTS: ([^\n]+)/)[1].split(',');
  assert.deepEqual(new Set(declared),AUTH_EVENTS);
});
test('API and hosted-login/MFA fixtures retain their meaning after sanitization',async()=>{
  const f=fixture();
  const fixtures=require('./fixtures/classic-cloudtrail.json');
  for (const event of [raw,...fixtures]) {
    const before=f.messages.length;
    await f.send(event);
    assert.equal(f.messages.length,before+1,event.eventName);
    assert.deepEqual(normalized(f.messages.at(-1).event,cfg),normalized(event,cfg),event.eventName);
  }
});
test('passwords, tokens, codes, SDK bodies and unexpected nested objects never enter the audit queue',async()=>{
  const f=fixture();
  await f.send({...raw,requestParameters:{password:'SECRET',accessToken:'SECRET',code:'SECRET'},
    responseElements:{password:'SECRET'},errorMessage:'SECRET',
    additionalEventData:{...raw.additionalEventData,password:'SECRET',requestParameters:{password:'SECRET'},
      responseParameters:{status:200,password:'SECRET'}}});
  assert.equal(f.messages.length,1);assert.ok(!JSON.stringify(f.messages).includes('SECRET'));
  assert.equal(normalized(f.messages[0].event,cfg).result,'Failure');
  await f.send({...raw,additionalEventData:{...raw.additionalEventData,sub:{password:'SECRET'}}});
  assert.ok(!JSON.stringify(f.messages).includes('SECRET'));
});
test('foreign pools, conflicting identifiers, regions, accounts and unrelated operations are filtered without queueing',async()=>{
  const f=fixture();
  for (const event of [{...raw,eventName:'DescribeUserPool'},
    {...raw,additionalEventData:{userPoolId:'foreign',clientId:cfg.clientId}},
    {...raw,requestParameters:{userPoolId:'foreign'}},
    {...raw,resources:[{ARN:'arn:aws:cognito-idp:ap-southeast-1:123456789012:userpool/foreign'}]},
    {...raw,awsRegion:'us-east-1'}, {...raw,eventID:'malformed'},
    {...raw,additionalEventData:{userPoolId:'foreign',requestParameters:{sub:raw.additionalEventData.sub}}}]) await f.send(event);
  await f.send(raw,{account:'other'});await f.send(raw,{region:'us-east-1'});
  assert.equal(f.messages.length,0);
});
test('subject-only token APIs remain candidates requiring a local-user match at the consumer',async()=>{
  const f=fixture();
  await f.send({...raw,additionalEventData:{sub:raw.additionalEventData.sub,responseParameters:{status:200}}});
  assert.equal(f.messages.length,1);assert.equal(normalized(f.messages[0].event,cfg).scope,'missing');
  await f.send({...raw,eventName:'InitiateAuth',additionalEventData:{sub:raw.additionalEventData.sub}});
  assert.equal(f.messages.length,1);
});
test('SQS failure rejects the invocation so Lambda retries rather than dropping the event',async()=>{
  const f=fixture({failSend:true});await assert.rejects(f.send(raw),/offline/);
});
