'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {settings}=require('../src/settings');
const {resetConfigForTests}=require('@crm/shared/config');
const base={NODE_ENV:'production',DB_SCHEMA:'users',DB_SSL:'true',DB_SSL_CA:'/cert.pem',
  COGNITO_USER_POOL_ID:'pool',COGNITO_CLIENT_ID:'client',COGNITO_DOMAIN:'https://crm.example.com',
  AUTH_CALLBACK_URL:'https://app.example.com/auth/callback',AUTH_LOGOUT_URL:'https://app.example.com/',
  WORKER_ENABLED:'true',CLOUDTRAIL_AUDIT_ENABLED:'true',IDENTITY_JOB_QUEUE_URL:'identity',
  MAINTENANCE_QUEUE_URL:'maintenance',AUTH_AUDIT_QUEUE_URL:'audit'};
function configured(changes) {
  const previous={...process.env};
  try {
    Object.assign(process.env,base,changes);resetConfigForTests();return settings();
  } finally {process.env=previous;resetConfigForTests();}
}
test('production workers require shared maintenance and enabled audit queues',()=>{
  assert.throws(()=>configured({MAINTENANCE_QUEUE_URL:''}),/MAINTENANCE_QUEUE_URL/);
  assert.throws(()=>configured({AUTH_AUDIT_QUEUE_URL:''}),/AUTH_AUDIT_QUEUE_URL/);
  const config=configured({});assert.equal(config.maintenanceQueueUrl,'maintenance');assert.equal(config.auditQueueUrl,'audit');
});
test('disabled auditing or workers do not require unused queues; local development may use fallback',()=>{
  assert.doesNotThrow(()=>configured({CLOUDTRAIL_AUDIT_ENABLED:'false',AUTH_AUDIT_QUEUE_URL:''}));
  assert.doesNotThrow(()=>configured({WORKER_ENABLED:'false',MAINTENANCE_QUEUE_URL:'',AUTH_AUDIT_QUEUE_URL:''}));
  assert.doesNotThrow(()=>configured({NODE_ENV:'development',MAINTENANCE_QUEUE_URL:'',AUTH_AUDIT_QUEUE_URL:''}));
});
test('MFA exemptions default to empty and parse comma-separated subjects',()=>{
  assert.deepEqual(configured({MFA_EXEMPT_SUBJECTS:''}).mfaExemptSubjects,new Set());
  const config=configured({MFA_EXEMPT_SUBJECTS:' user-1, ,user-2,user-1 '});
  assert.deepEqual(config.mfaExemptSubjects,new Set(['user-1','user-2']));
});
