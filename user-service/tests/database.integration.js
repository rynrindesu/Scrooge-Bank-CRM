'use strict';
// Explicit opt-in: run ONLY against a disposable PostgreSQL cluster, never crm/Aurora.
// TEST_PG_PORT defaults to 55433; password is a synthetic test-only credential.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {Client}=require('pg');
const {runMigrations}=require('../scripts/migrate');
const {createImporter}=require('../src/cloudtrail');
const {createAuth}=require('../src/auth');
const {createJobs}=require('../src/jobs');
const {writeAudit}=require('@crm/shared');
const {randomUUID}=require('node:crypto');
const root=path.join(__dirname,'../..');
const connection={host:'127.0.0.1',port:Number(process.env.TEST_PG_PORT || 55433),user:'postgres',password:'isolated-test-only'};
const id='22222222-2222-4222-8222-222222222222';
const invitedId='33333333-3333-4333-8333-333333333333';
const config={poolId:'ap-southeast-1_test',clientId:'web',domain:'https://crm.auth.ap-southeast-1.amazoncognito.com'};
async function connect(database,user='postgres') {
  const client=new Client({...connection,database,user,password:user==='postgres'?connection.password:'test-service-only',options:'-c search_path=users'});
  await client.connect();return client;
}
function adapter(client) {
  return {query:(...args)=>client.query(...args),withTransaction:async fn=>{
    await client.query('BEGIN');try {const r=await fn(client);await client.query('COMMIT');return r;}
    catch(e){await client.query('ROLLBACK');throw e;}
  }};
}
async function denied(client,sql,code='42501') {
  await assert.rejects(client.query(sql),e=>e.code===code,sql);
}
async function snapshot(admin) {
  const result={};
  for (const table of ['user','audit_log','identity_job','audit_import_event','audit_import_cursor'])
    result[table]=(await admin.query(`SELECT md5(string_agg(row_to_json(t)::text,',' ORDER BY row_to_json(t)::text)) digest,count(*)::int count FROM users."${table}" t`)).rows[0];
  return result;
}
async function seed(admin) {
  await admin.query(`INSERT INTO users."user"(user_id,cognito_username,first_name,last_name,email,role,is_root_admin,status,mfa_enabled)
    VALUES($1,'test-user','Test','User','test@example.invalid','Admin',true,'Active',true)`,[id]);
  await admin.query(`INSERT INTO users.audit_log(crud_action,entity_id,agent_id,after_value) VALUES('Create',$1,$1,'preserved')`,[id]);
  await admin.query(`INSERT INTO users.identity_job(kind,user_id,state) VALUES('SIGN_OUT',$1,'Complete')`,[id]);
  await admin.query(`INSERT INTO users.audit_import_event(event_id) VALUES($1)`,[id]);
}
async function verifyRegistration(runtime) {
  const db={...adapter(runtime),writeAudit,logger:{warn:()=>{}}};
  let subject=id,group='RootAdmin',mfa=false,failAudit=false;
  const identity={provision:async()=>randomUUID(),
    tokens:async()=>({access_token:'test-only',expires_in:900}),
    verify:async()=>({sub:subject,iat:2000000000,auth_time:2000000000,'cognito:groups':[group]}),
    get:async()=>({UserMFASettingList:mfa?['SOFTWARE_TOKEN_MFA']:[]}),
    authFactors:async()=>({ConfiguredUserAuthFactors:[]})};
  const auth=createAuth({...db,writeAudit:async(tx,entry)=>{
    if(failAudit && entry.afterValue?.event==='LOGIN')throw new Error('simulated audit failure');
    return writeAudit(tx,entry);
  }},identity,{},config);
  const jobs=createJobs(db,identity),input={code:'test-code',codeVerifier:'v'.repeat(43)};
  const state=async()=> (await runtime.query('SELECT status,mfa_enabled FROM "user" WHERE user_id=$1',[subject])).rows[0];
  // Root bootstrap must be able to complete registration too.
  await runtime.query('UPDATE "user" SET status=\'PendingRegistration\',mfa_enabled=false WHERE user_id=$1',[id]);
  for(const role of ['RootAdmin','Admin','Agent']) {
    if(role!=='RootAdmin') {
      const job=(await runtime.query(`INSERT INTO identity_job(kind,actor_id,payload)
        VALUES('CREATE',$1,$2) RETURNING job_id`,[subject,{firstName:'Invited',lastName:role,email:`${role.toLowerCase()}@example.invalid`,role}])).rows[0];
      const result=await jobs.processJob(job.job_id);
      assert.equal(result?.state,'Complete');
      subject=result.user_id;
      const creation=(await runtime.query('SELECT after_value FROM audit_log WHERE entity_id=$1 AND crud_action=\'Create\'',[subject])).rows[0];
      assert.equal(JSON.parse(creation.after_value).status,'PendingRegistration');
    }
    group=role;mfa=false;
    assert.deepEqual(await state(),{status:'PendingRegistration',mfa_enabled:false});
    await assert.rejects(auth.exchange(input),{code:'UNAUTHENTICATED'});
    assert.deepEqual(await state(),{status:'PendingRegistration',mfa_enabled:false});
    mfa=true;
    await assert.rejects(auth.refresh({refreshToken:'test-refresh'}),{code:'UNAUTHENTICATED'});
    // A failure after both status and activation audit writes rolls them back.
    failAudit=true;
    await assert.rejects(auth.exchange(input));
    assert.deepEqual(await state(),{status:'PendingRegistration',mfa_enabled:false});
    assert.equal((await runtime.query('SELECT 1 FROM audit_log WHERE entity_id=$1 AND attribute_name=\'status\'',[subject])).rowCount,0);
    failAudit=false;
    assert.equal((await auth.exchange(input)).user.status,'Active');
    await auth.exchange(input);
    assert.deepEqual(await state(),{status:'Active',mfa_enabled:true});
    assert.equal((await runtime.query('SELECT 1 FROM audit_log WHERE entity_id=$1 AND attribute_name=\'status\'',[subject])).rowCount,1);
  }
  // Pending invitations may be disabled; disabled accounts cannot activate.
  const pendingId=randomUUID();
  await runtime.query(`INSERT INTO "user"(user_id,cognito_username,first_name,last_name,email,role)
    VALUES($1::uuid,$1::text,'Pending','Fixture','pending@example.invalid','Agent')`,[pendingId]);
  subject=pendingId;group='Agent';
  assert.equal((await state()).status,'PendingRegistration');
  await denied(runtime,`UPDATE "user" SET disabled_reason='Invalid for a pending account' WHERE user_id='${pendingId}'`,'23514');
  await runtime.query('UPDATE "user" SET status=\'Disabled\',disabled_reason=\'Invitation revoked\' WHERE user_id=$1',[subject]);
  await assert.rejects(auth.exchange(input),{code:'UNAUTHENTICATED'});
  assert.equal((await state()).status,'Disabled');
  await denied(runtime,`UPDATE "user" SET status='Disabled',disabled_reason='Cannot disable root' WHERE user_id='${id}'`,'23514');
  console.log('PASS registration: invitation provisioning, Root Admin/Admin/Agent first login, MFA/refresh denial, audit rollback and disabled constraints');
}
async function verify(admin,database) {
  const runtime=await connect(database,'users_svc');
  try {
    assert.equal((await runtime.query("SELECT has_schema_privilege(current_user,'users','CREATE') can_create")).rows[0].can_create,false);
    assert.equal((await runtime.query("SELECT has_table_privilege(current_user,'audit_log','TRUNCATE') can_truncate")).rows[0].can_truncate,false);
    assert.equal((await admin.query("SELECT pg_get_userbyid(relowner) owner FROM pg_class WHERE oid='users.audit_log'::regclass")).rows[0].owner,'users_owner');
    await runtime.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id) VALUES('Read','test','test')`);
    assert.ok((await runtime.query('SELECT * FROM audit_log')).rowCount);
    for(const sql of ["UPDATE audit_log SET agent_id='tamper'","DELETE FROM audit_log",'TRUNCATE audit_log',
      'ALTER TABLE audit_log DISABLE TRIGGER ALL','DROP TABLE audit_log','ALTER SCHEMA users RENAME TO stolen',
      'CREATE TABLE users.shadow(x int)','SET ROLE users_owner','SET ROLE users_migrator',
      "CREATE OR REPLACE FUNCTION users.reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'",
      "UPDATE schema_migration SET name='tamper'",'TRUNCATE "user"','DELETE FROM "user"','DELETE FROM audit_import_event'])
      await denied(runtime,sql);
    await runtime.query('UPDATE "user" SET first_name=first_name');
    await runtime.query('UPDATE identity_job SET attempts=attempts');
    await runtime.query("UPDATE audit_import_cursor SET updated_at=updated_at WHERE cursor_id='cognito'");
    await runtime.query("INSERT INTO auth_rate_limit(bucket_key,window_start,hits) VALUES('test',now(),1)");
    await runtime.query("DELETE FROM auth_rate_limit WHERE bucket_key='test'");
    await denied(admin,'TRUNCATE users.audit_log','P0001');
    await denied(admin,'TRUNCATE users."user" CASCADE','P0001');
    await denied(admin,"UPDATE users.audit_log SET agent_id='tamper'",'P0001');
    // Real database proof of importer idempotency and atomic rollback under runtime grants.
    const event={eventSource:'cognito-idp.amazonaws.com',eventName:'ChangePassword',eventType:'AwsApiCall',
      eventID:'11111111-1111-4111-8111-111111111111',eventTime:'2026-10-09T04:00:00Z',
      additionalEventData:{userPoolId:config.poolId,sub:id,responseParameters:{status:200}}};
    const client={send:async()=>({Events:[{CloudTrailEvent:JSON.stringify(event)}]})};
    const importer=createImporter(adapter(runtime),config,null,{client,now:()=>Date.parse('2026-10-10T00:00:00Z')});
    const window={start:'2026-10-09T03:00:00Z',end:'2026-10-09T05:00:00Z'};
    const before=await snapshot(admin);
    assert.equal((await importer(window)).imported,1);assert.equal((await importer(window)).imported,0);
    const after=await snapshot(admin);
    assert.deepEqual(before.identity_job,after.identity_job);assert.deepEqual(before.audit_import_cursor,after.audit_import_cursor);
    assert.equal(after.audit_log.count,before.audit_log.count+1);
    // Make audit insertion fail, then ensure dedupe and cutoff are not committed.
    event.eventID='11111111-1111-4111-8111-222222222222';
    await admin.query('REVOKE INSERT ON users.audit_log FROM users_svc');
    await assert.rejects(importer(window),e=>e.code==='42501');
    assert.equal((await admin.query('SELECT 1 FROM users.audit_import_event WHERE event_id=$1',[event.eventID])).rowCount,0);
    await admin.query('GRANT INSERT ON users.audit_log TO users_svc');
    // Runtime credentials cannot even start migrations.
    await assert.rejects(runMigrations(adapter(runtime)),/require users_migrator/);
    await verifyRegistration(runtime);
  } finally {await runtime.end();}
}
async function main() {
  if(process.env.RUN_ISOLATED_DB_TESTS!=='true')throw new Error('Set RUN_ISOLATED_DB_TESTS=true against a disposable cluster on port 55433');
  if(connection.port===5433)throw new Error('Refusing the live local database port');
  const control=await connect('postgres');
  const setup=await fs.readFile(path.join(root,'infrastructure/sql/setup-users.sql'),'utf8');
  const migration1=await fs.readFile(path.join(root,'user-service/migrations/001_users.sql'),'utf8');
  try {
    for(const scenario of ['fresh_shared','existing_001','legacy_shared']) {
      const database=`cs301_test_${scenario}_${Date.now()}`;
      await control.query(`CREATE DATABASE "${database}"`);
      const admin=await connect(database);
      try {
        if(scenario==='fresh_shared') {
          const shared=(await fs.readFile(path.join(root,'infrastructure/sql/setup-schemas.sql'),'utf8')).replace('\\ir setup-users.sql',()=>setup);
          await admin.query(shared);
        } else if(scenario==='existing_001') {
          await admin.query('CREATE SCHEMA users AUTHORIZATION users_svc; SET ROLE users_svc');
          await admin.query(migration1);
          await admin.query('CREATE TABLE schema_migration(name text PRIMARY KEY,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now())');
          await admin.query("INSERT INTO schema_migration(name) VALUES('001_users.sql')");
          await admin.query('RESET ROLE');
          await seed(admin);
          await admin.query(`INSERT INTO users."user"(user_id,cognito_username,first_name,last_name,email,role)
            VALUES($1,'old-invite','Old','Invitation','old-invite@example.invalid','Agent')`,[invitedId]);
        } else {
          // Exact eight-column audit table created by the previous shared setup.
          await admin.query(`CREATE SCHEMA users;
            CREATE TABLE users.audit_log(log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              crud_action text NOT NULL CHECK(crud_action IN ('Create','Read','Update','Delete')),
              entity_id text NOT NULL,attribute_name text,before_value text,after_value text,agent_id text NOT NULL,date_time timestamptz NOT NULL DEFAULT now());
            INSERT INTO users.audit_log(crud_action,entity_id,agent_id) VALUES('Create','legacy','legacy')`);
        }
        let before;
        if(scenario==='existing_001')before=await snapshot(admin);
        await admin.query(setup);
        await admin.query("ALTER ROLE users_svc PASSWORD 'test-service-only'; ALTER ROLE users_migrator PASSWORD 'test-service-only'");
        const migrator=await connect(database,'users_migrator');
        try {await runMigrations(adapter(migrator));await runMigrations(adapter(migrator));} finally {await migrator.end();}
        if(before) {
          const after=await snapshot(admin);
          for(const table of ['identity_job','audit_import_event','audit_import_cursor'])assert.deepEqual(after[table],before[table],table);
          assert.equal(after.audit_log.count,before.audit_log.count+1);
          assert.equal((await admin.query("SELECT 1 FROM users.audit_log WHERE after_value='preserved'")).rowCount,1);
          assert.equal((await admin.query('SELECT status FROM users."user" WHERE user_id=$1',[invitedId])).rows[0].status,'PendingRegistration');
          assert.equal((await admin.query('SELECT status FROM users."user" WHERE user_id=$1',[id])).rows[0].status,'Active');
          assert.equal(after.user.count,before.user.count);
          assert.ok((await admin.query('SELECT credentials_valid_after FROM users."user"')).rows.every(row=>row.credentials_valid_after==='0'));
        } else await seed(admin);
        if(scenario==='legacy_shared')assert.equal((await admin.query("SELECT 1 FROM users.audit_log WHERE entity_id='legacy'")).rowCount,1);
        await verify(admin,database);
        console.log(`PASS ${scenario}: migrations repeat safely, data preserved, runtime privileges and transactional replay verified`);
      } finally {await admin.end();}
    }
  } finally {await control.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
