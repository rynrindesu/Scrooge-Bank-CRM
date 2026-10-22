'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {parseConfirmation,createRecoveryAudit}=require('../src/recovery-audit');
const {accessAllowed}=require('../src/policy');
const config={poolId:'pool',clientId:'web',region:'ap-southeast-1',recoveryQueueUrl:'https://sqs.example/queue'};
const id='11111111-1111-4111-8111-111111111111',userId='22222222-2222-4222-8222-222222222222';
const record={version:1,eventId:id,event:'PASSWORD_RESET',userPoolId:'pool',clientId:'web',userId,occurredAt:'2026-01-01T00:00:00.000Z'};
function lambdaFixture({fail=false}={}) {
  // Test the exact inline JavaScript deployed by CloudFormation, not a copied handler.
  const template=fs.readFileSync(require.resolve('../../infrastructure/recovery-audit.yaml'),'utf8').replace(/\r\n/g,'\n');
  const code=template.split('        ZipFile: |\n')[1].split('  CognitoInvokePermission:')[0]
    .split('\n').map(line=>line.startsWith('          ')?line.slice(10):line).join('\n');
  const sent=[],logs=[],exports={};
  const sdk={SQSClient:class {async send(command){sent.push(command.input);if(fail)throw new Error('secret SDK details');}},
    SendMessageCommand:class {constructor(input){this.input=input;}}};
  vm.runInNewContext(code,{exports,require:name=>{assert.equal(name,'@aws-sdk/client-sqs');return sdk;},
    process:{env:{EXPECTED_POOL_ID:'pool',EXPECTED_CLIENT_ID:'web',RECOVERY_QUEUE_URL:config.recoveryQueueUrl}},
    console:{info:line=>logs.push(line)},AbortSignal});
  const event={triggerSource:'PostConfirmation_ConfirmForgotPassword',userPoolId:'pool',callerContext:{clientId:'web'},
    request:{userAttributes:{sub:userId,email:'private@example.com'},clientMetadata:{code:'654321',password:'NeverLogThis!'}},response:{}};
  return {handler:exports.handler,event,sent,logs};
}
test('deployed trigger emits only confirmed reset subject/time and returns the Cognito event',async()=>{
  const f=lambdaFixture();assert.equal(await f.handler(f.event,{awsRequestId:id}),f.event);
  assert.equal(f.sent.length,1);
  const delivered=parseConfirmation(f.sent[0].MessageBody,config);
  assert.equal(delivered.userId,userId);assert.equal(delivered.eventId,id);
  assert.equal(/private@example|654321|NeverLogThis|clientMetadata/.test(JSON.stringify([...f.sent,...f.logs])),false);
});
test('sign-up does not create a reset; foreign pool/client and missing subject are rejected',async()=>{
  const f=lambdaFixture();
  await f.handler({...f.event,triggerSource:'PostConfirmation_ConfirmSignUp'},{awsRequestId:id});
  assert.equal(f.sent.length,0);
  for(const patch of [{userPoolId:'foreign'},{callerContext:{clientId:'foreign'}},{request:{userAttributes:{}}}])
    await assert.rejects(f.handler({...f.event,...patch},{awsRequestId:id}),/ScopeMismatch/);
  assert.equal(f.sent.length,0);assert.equal(f.logs.length,0);
});
test('failed publish is surfaced with sanitized backup evidence and no raw provider error',async()=>{
  const f=lambdaFixture({fail:true});
  await assert.rejects(f.handler(f.event,{awsRequestId:id}),/RecoveryConfirmationDeliveryFailed/);
  assert.equal(f.logs.length,1);
  assert.equal(JSON.parse(f.logs[0]).recoveryConfirmation.eventId,id);
});
test('consumer rejects foreign, malformed, future and extra-field messages',()=>{
  for(const patch of [{userPoolId:'foreign'},{clientId:'other'},{userId:'invalid'},{version:2},
    {event:'LOGIN'},{occurredAt:'2099-01-01T00:00:00.000Z'},{password:'do-not-store'}])
    assert.throws(()=>parseConfirmation(JSON.stringify({...record,...patch}),config),/InvalidRecoveryConfirmation/);
  assert.throws(()=>parseConfirmation('{',config));
});
function consumerFixture({missing=false,auditFailure=false,deleteFailure=false,bodies=[record,record]}={}) {
  let committed=false,cutoff=0;const audit=[],deleted=[],warnings=[];
  const db={logger:{warn:s=>warnings.push(s)},withTransaction:async fn=>{
    let pending=false,nextCutoff=cutoff;const writes=[];
    const result=await fn({query:async(sql,args)=>{
      if(sql.startsWith('INSERT INTO recovery_audit_event')){pending=!committed;return{rowCount:pending?1:0};}
      if(sql.startsWith('SELECT user_id'))return{rows:missing?[]:[{user_id:userId}]};
      if(sql.startsWith('INSERT INTO audit_log')){if(auditFailure)throw Error('DB down');writes.push(args);return{};}
      if(sql.startsWith('UPDATE')){nextCutoff=Math.max(cutoff,args[1]);return{};}
      throw Error('Unexpected SQL');
    }});
    committed ||= pending;cutoff=nextCutoff;audit.push(...writes);return result;
  }};
  const client={send:async cmd=>{
    if(cmd.constructor.name==='ReceiveMessageCommand')return{Messages:bodies.map((e,i)=>({Body:JSON.stringify(e),ReceiptHandle:`receipt-${i}`}))};
    assert.equal(committed,true,'never acknowledge before committing');
    if(deleteFailure)throw Error('delete failed');deleted.push(cmd.input.ReceiptHandle);return{};
  }};
  return {drain:createRecoveryAudit(db,config,{client}),audit,deleted,warnings,get cutoff(){return cutoff;}};
}
test('duplicate delivery creates one attributed audit record and cutoff, then acknowledges both',async()=>{
  const f=consumerFixture();assert.deepEqual(await f.drain(),{imported:1,failed:0});
  assert.equal(f.audit.length,1);assert.equal(f.deleted.length,2);
  assert.equal(f.audit[0][0],userId);assert.equal(f.audit[0][2],record.occurredAt);
  assert.equal(JSON.parse(f.audit[0][1]).result,'Success');
  const user={status:'Active',role:'Agent',is_root_admin:false,tokens_valid_after:0,credentials_valid_after:f.cutoff};
  const claims={iat:f.cutoff+100,auth_time:f.cutoff-10,'cognito:groups':['Agent']};
  assert.equal(accessAllowed(user,claims),false);
  assert.equal(accessAllowed(user,{...claims,auth_time:f.cutoff+10}),true);
});
for(const options of [{missing:true},{auditFailure:true}])test(`failed transaction stays retryable ${JSON.stringify(options)}`,async()=>{
  const f=consumerFixture(options);assert.deepEqual(await f.drain(),{imported:0,failed:2});
  assert.equal(f.deleted.length,0);assert.equal(f.audit.length,0);assert.equal(f.cutoff,0);
});
test('failed SQS acknowledgement after commit does not duplicate an audit on redelivery',async()=>{
  const f=consumerFixture({deleteFailure:true});
  assert.deepEqual(await f.drain(),{imported:1,failed:2});
  assert.deepEqual(await f.drain(),{imported:0,failed:2});assert.equal(f.audit.length,1);
});
