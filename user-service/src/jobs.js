'use strict';
const { AppError } = require('@crm/shared');
const { publicUser, canCreate } = require('./policy');
function createJobs(db,identity) {
  async function processJob(id,{before}={}) {
    try {
      return await db.withTransaction(async tx => {
        // Recheck the scan's eligibility under the lock: another worker may have
        // completed or attempted this job after the batch selected its ID.
        const job = (await tx.query(before
          ? `SELECT * FROM identity_job WHERE job_id=$1 AND created_at < $2::timestamptz
            AND (attempts=0 OR updated_at < $2::timestamptz-interval '30 seconds')
            FOR UPDATE SKIP LOCKED`
          : 'SELECT * FROM identity_job WHERE job_id=$1 FOR UPDATE SKIP LOCKED',before?[id,before]:[id])).rows[0];
        if (!job) return null;
        if (job.state === 'Complete') return job;
        if (job.kind === 'CREATE') {
          const p = job.payload;
          if (job.actor_id) {
            const actor = (await tx.query('SELECT * FROM "user" WHERE user_id=$1 FOR SHARE',[job.actor_id])).rows[0];
            if (!actor || actor.status !== 'Active' || !canCreate({role:actor.role,isRootAdmin:actor.is_root_admin},p.role))
              throw Object.assign(new Error('Provisioning actor is no longer authorized'),{name:'ProvisioningActorNoLongerAuthorized'});
          }
          const username = `crm-${job.job_id}`;
          const userId = await identity.provision(username,p);
          const created = (await tx.query(`INSERT INTO "user"(user_id,cognito_username,first_name,last_name,email,role,is_root_admin,created_by,status)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PendingRegistration') RETURNING *`,
            [userId,username,p.firstName,p.lastName,p.email,p.role,!!p.isRootAdmin,job.actor_id])).rows[0];
          await db.writeAudit(tx,{crudAction:'Create',entityId:userId,agentId:job.actor_id || 'system:bootstrap',afterValue:publicUser(created)});
          await tx.query('UPDATE identity_job SET user_id=$2 WHERE job_id=$1',[id,userId]);
        } else {
          const user = (await tx.query('SELECT * FROM "user" WHERE user_id=$1 FOR UPDATE',[job.user_id])).rows[0];
          if (!user) throw new Error('IdentityJobUserMissing');
          if (job.kind === 'DISABLE') await identity.disable(user.cognito_username);
          await identity.signOut(user.cognito_username);
          // Close the race with refreshes issued while the remote sign-out was pending.
          await tx.query(`UPDATE "user" SET tokens_valid_after=GREATEST(tokens_valid_after,
            floor(extract(epoch FROM clock_timestamp()))::bigint) WHERE user_id=$1`,[user.user_id]);
        }
        return (await tx.query(`UPDATE identity_job SET state='Complete',attempts=attempts+1,last_error=NULL,
          updated_at=now() WHERE job_id=$1 RETURNING *`,[id])).rows[0];
      });
    } catch (err) {
      // Never log SDK bodies, passwords or tokens; keep a bounded diagnostic name only.
      const safeName = /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(err.name || '') ? err.name : 'IdentitySyncError';
      await db.query(`UPDATE identity_job SET attempts=attempts+1,last_error=$2,updated_at=now() WHERE job_id=$1 AND state='Pending'`,[id,safeName]);
      db.logger.warn('Identity synchronization pending',{jobId:id,errorName:safeName});
      return null;
    }
  }
  async function status(actor,id) {
    const job = (await db.query('SELECT * FROM identity_job WHERE job_id=$1',[id])).rows[0];
    if (!job || job.actor_id !== actor.userId) throw new AppError('NOT_FOUND');
    const user = job.user_id ? (await db.query('SELECT * FROM "user" WHERE user_id=$1',[job.user_id])).rows[0] : null;
    return { jobId:id,status:job.state,attempts:job.attempts,...(user && {user:publicUser(user)}) };
  }
  async function drain({before,after=null}) {
    const jobs = await db.query(`SELECT job_id FROM identity_job WHERE state='Pending'
      AND created_at < $1::timestamptz
      AND (attempts=0 OR updated_at < $1::timestamptz-interval '30 seconds')
      AND ($2::uuid IS NULL OR job_id > $2::uuid) ORDER BY job_id LIMIT 10`,[before,after]);
    for (const job of jobs.rows) await processJob(job.job_id,{before});
    // Advance even past failures or locked rows. Reusing the same cutoff/cursor
    // across deliveries makes a finite scan, rather than cycling failed jobs.
    return {count:jobs.rows.length,after:jobs.rows.at(-1)?.job_id || after};
  }
  return { processJob,status,drain };
}
module.exports = { createJobs };
