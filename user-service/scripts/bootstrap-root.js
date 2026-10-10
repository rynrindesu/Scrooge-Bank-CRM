'use strict';
const db = require('@crm/shared');
const { settings } = require('../src/settings');
const { createIdentity } = require('../src/cognito');
const { createUsers } = require('../src/users');
const { createJobs } = require('../src/jobs');
const v = require('../src/validation');
async function main() {
  const [email,firstName,lastName] = process.argv.slice(2);
  const profile = {...v.createInput({email,firstName,lastName,role:'Admin'}),isRootAdmin:true};
  const users=createUsers(db),jobs=createJobs(db,createIdentity(settings()));
  const job=await users.queueCreate(null,profile,'bootstrap-root-v1',true);
  const result=await jobs.processJob(job.job_id);
  if (result?.state !== 'Complete') throw new Error(`Root provisioning is pending. Rerun this command with the same values. Job: ${job.job_id}`);
  console.log(`Root Admin ready: ${result.user_id}. Use the Cognito invitation email to sign in and enroll TOTP MFA.`);
}
main().catch(e => { console.error(e.message); process.exitCode=1; }).finally(db.closePool);
