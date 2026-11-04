'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {canCreate,canManage,accessAllowed}=require('../src/policy');
const v=require('../src/validation');
const root={userId:'root',role:'Admin',isRootAdmin:true};
const admin={userId:'admin-a',role:'Admin',isRootAdmin:false};
const agent={userId:'agent',role:'Agent',isRootAdmin:false};
test('role creation matrix enforces Root Admin -> Admin -> owned Agent',()=>{
  assert.equal(canCreate(root,'Admin'),true); assert.equal(canCreate(root,'Agent'),false);
  assert.equal(canCreate(admin,'Admin'),false); assert.equal(canCreate(admin,'Agent'),true);
  assert.equal(canCreate(agent,'Agent'),false); assert.equal(canCreate(null,'Admin'),false);
});
test('management protects root, peers and another admins agents',()=>{
  assert.equal(canManage(root,{role:'Admin',is_root_admin:false}),true);
  assert.equal(canManage(root,{role:'Admin',is_root_admin:true}),false);
  assert.equal(canManage(admin,{role:'Admin',is_root_admin:false}),false);
  assert.equal(canManage(admin,{role:'Agent',created_by:'admin-a'}),true);
  assert.equal(canManage(admin,{role:'Agent',created_by:'admin-b'}),false);
  assert.equal(canManage(agent,{role:'Agent',created_by:'agent'}),false);
});
test('status, cutoff and token roles must all match the current record',()=>{
  const row={status:'Active',tokens_valid_after:100,role:'Agent',is_root_admin:false};
  const p={iat:101,'cognito:groups':['Agent']};
  assert.equal(accessAllowed(row,p),true);
  assert.equal(accessAllowed({...row,status:'Disabled'},p),false);
  assert.equal(accessAllowed({...row,status:'PendingRegistration'},p),false);
  assert.equal(accessAllowed(row,{...p,iat:100}),false);
  assert.equal(accessAllowed(row,{...p,iat:undefined}),false);
  assert.equal(accessAllowed(row,{...p,'cognito:groups':['Admin']}),false);
  assert.equal(accessAllowed(row,{...p,'cognito:groups':['RootAdmin']}),false);
});
test('self-service rejects mass assignment; email is normalized on creation',()=>{
  for(const key of ['role','status','isRootAdmin','createdBy','userId','email'])
    assert.throws(()=>v.updateInput({[key]:'something'}),{code:'VALIDATION_FAILED'});
  assert.deepEqual(v.updateInput({firstName:' Darren '}),{firstName:'Darren'});
  assert.equal(v.createInput({firstName:'A',lastName:'B',email:' STAFF@EXAMPLE.COM ',role:'Agent'}).email,'staff@example.com');
  assert.throws(()=>v.createInput({firstName:'A',lastName:'B',email:'bad',role:'Agent'}),{code:'VALIDATION_FAILED'});
  assert.throws(()=>v.page('101','pageSize',20,100),{code:'VALIDATION_FAILED'});
});

test('credential event-time cutoff rejects refreshed old authentication but preserves newer login',()=>{
  const row={status:'Active',tokens_valid_after:0,credentials_valid_after:150,role:'Agent',is_root_admin:false};
  const claims={iat:300,'cognito:groups':['Agent']};
  assert.equal(accessAllowed(row,{...claims,auth_time:100}),false);
  assert.equal(accessAllowed(row,{...claims,auth_time:150}),false);
  assert.equal(accessAllowed(row,claims),false);
  assert.equal(accessAllowed(row,{...claims,auth_time:200}),true);
});
