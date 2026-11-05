'use strict';
const { AppError } = require('@crm/shared');
const v = require('./validation');
const { canCreate, canRead, requireManagement, publicUser } = require('./policy');
function createUsers(db, { notifyJob = async () => {} } = {}) {
  // identity_job is the durable record. Notify only after its transaction commits;
  // daily reconciliation recovers a crash or failed queue send in this gap.
  async function commitJob(fn) {
    let jobId;
    const result = await db.withTransaction(tx => fn(tx, id => { jobId = id; }));
    if (jobId) await notifyJob(jobId);
    return result;
  }
  async function row(tx, id, lock = false) {
    const { rows } = await tx.query(`SELECT * FROM "user" WHERE user_id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!rows[0]) throw new AppError('NOT_FOUND', 'User not found');
    return rows[0];
  }
  async function current(tx, actor) {
    const r = await row(tx, actor.userId, true);
    if (r.status !== 'Active' || r.role !== actor.role || r.is_root_admin !== actor.isRootAdmin)
      throw new AppError('UNAUTHENTICATED');
    return r;
  }
  async function queueCreate(actor, input, key, bootstrap = false) {
    try {
      return await commitJob(async (tx, queued) => {
        // Serializes provisioning reservations so email/root checks are deterministic.
        await tx.query('SELECT pg_advisory_xact_lock(301002)');
        if (!bootstrap) {
          await current(tx, actor);
          if (!canCreate(actor,input.role)) throw new AppError('FORBIDDEN', 'Only Root Admin creates Admins; Admins create their own Agents');
        }
        const old = await tx.query('SELECT * FROM identity_job WHERE idempotency_key=$1', [key]);
        if (old.rows[0]) {
          const job = old.rows[0];
          if (job.actor_id !== (actor?.userId || null) ||
              Object.keys(job.payload).length !== Object.keys(input).length ||
              Object.keys(input).some(k => job.payload[k] !== input[k]))
            throw new AppError('IDEMPOTENCY_CONFLICT');
          if (job.state === 'Pending') queued(job.job_id);
          return job;
        }
        if (bootstrap && (await tx.query('SELECT 1 FROM "user" WHERE is_root_admin')).rowCount)
          throw new AppError('INVALID_STATE', 'Root Admin already exists');
        if ((await tx.query('SELECT 1 FROM "user" WHERE lower(email)=$1', [input.email])).rowCount)
          throw new AppError('DUPLICATE', 'Email is already registered');
        const { rows } = await tx.query(`INSERT INTO identity_job(kind,actor_id,payload,idempotency_key)
          VALUES('CREATE',$1,$2,$3) RETURNING *`, [actor?.userId || null,input,key]);
        queued(rows[0].job_id);
        return rows[0];
      });
    } catch (e) { if (db.isUniqueViolation(e)) throw new AppError('DUPLICATE', 'Email or Root Admin provisioning is already reserved'); throw e; }
  }
  return {
    row, current, queueCreate, notifyJob,
    async auditActors(actor, filters) {
      if (actor.role !== 'Admin') throw new AppError('FORBIDDEN');
      v.object(filters, ['ids']);
      const ids = v.text(filters.ids, 'ids', 3699).split(',');
      if (ids.length > 100) v.invalid('ids', 'must contain at most 100 UUIDs');
      const uniqueIds = [...new Set(ids.map(id => v.uuid(id, 'ids').toLowerCase()))];
      // Audit readers can identify actors across management scopes, but receive
      // only display metadata. Disabled users remain identifiable in old records.
      return db.withTransaction(async tx => {
        const { rows } = await tx.query(`SELECT user_id, first_name, last_name, role, is_root_admin
          FROM "user" WHERE user_id = ANY($1::uuid[])`, [uniqueIds]);
        const items = rows.map(user => ({ userId: user.user_id,
          name: `${user.first_name} ${user.last_name}`.trim(),
          role: user.is_root_admin ? 'Root Admin' : user.role }));
        await db.writeAudit(tx, { crudAction: 'Read', entityId: 'audit_log', agentId: actor.userId,
          afterValue: { resource: 'audit_actors', actorIds: uniqueIds, resultCount: items.length } });
        return { items };
      });
    },
    async get(actor, id) {
      return db.withTransaction(async tx => {
        const target = await row(tx,id);
        if (!canRead(actor,target)) throw new AppError('NOT_FOUND','User not found');
        await db.writeAudit(tx,{crudAction:'Read',entityId:id,agentId:actor.userId});
        return publicUser(target);
      });
    },
    async list(actor, filters) {
      if (actor.role !== 'Admin') throw new AppError('FORBIDDEN');
      v.object(filters,['page','pageSize','role','status','search']);
      const page = v.page(filters.page,'page',1,1000000);
      const pageSize = v.page(filters.pageSize,'pageSize',20,100);
      if (filters.role && !['Admin','Agent'].includes(filters.role)) v.invalid('role','must be Admin or Agent');
      if (filters.status && !['PendingRegistration','Active','Disabled'].includes(filters.status))
        v.invalid('status','must be PendingRegistration, Active or Disabled');
      const search = filters.search === undefined ? '' : v.text(filters.search,'search',100,0);
      return db.withTransaction(async tx => {
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        const directoryRole = actor.isRootAdmin && filters.role !== 'Agent' ? 'Admin' : 'Agent';
        const scope = directoryRole === 'Admin' ? "role='Admin' AND NOT is_root_admin" : "role='Agent'";
        const params = [];
        let where = scope;
        for (const name of ['role','status']) if (filters[name]) { params.push(filters[name]); where += ` AND ${name}=$${params.length}`; }
        if (search) {
          // % and _ in the search term are literal characters, not wildcards.
          params.push(`%${search.replace(/[\\%_]/g,'\\$&')}%`);
          where += ` AND (first_name||' '||last_name ILIKE $${params.length} OR email ILIKE $${params.length})`;
        }
        const total = await tx.query(`SELECT count(*)::integer AS count FROM "user" WHERE ${where}`,params);
        const result = await tx.query(`SELECT * FROM "user" WHERE ${where} ORDER BY created_at,user_id LIMIT $${params.length+1} OFFSET $${params.length+2}`,
          [...params,pageSize,(page-1)*pageSize]);
        await db.writeAudit(tx,{crudAction:'Read',entityId:'users:list',agentId:actor.userId,
          afterValue:{resource:'users-directory',role:directoryRole,status:filters.status || null,page,pageSize,...(search && {search})}});
        return { items: result.rows.map(publicUser), page, pageSize, totalItems:total.rows[0].count };
      });
    },
    async update(actor,id,body) {
      const patch = v.updateInput(body);
      return db.withTransaction(async tx => {
        await current(tx,actor);
        const before = await row(tx,id,true);
        if (actor.userId !== id) requireManagement(actor,before);
        const after = (await tx.query(`UPDATE "user" SET first_name=$2,last_name=$3 WHERE user_id=$1 RETURNING *`,
          [id,patch.firstName ?? before.first_name,patch.lastName ?? before.last_name])).rows[0];
        await db.auditChanges(tx,{entityId:id,agentId:actor.userId,before:publicUser(before),after:publicUser(after),fields:['firstName','lastName']});
        return publicUser(after);
      });
    },
    async disable(actor,id,body) {
      v.object(body,['reason']); const reason = v.text(body.reason,'reason',1000);
      return commitJob(async (tx, queued) => {
        await current(tx,actor);
        const before = await row(tx,id,true);
        if (before.is_root_admin) throw new AppError('FORBIDDEN','Root Admin cannot be disabled');
        requireManagement(actor,before);
        if (before.status === 'Disabled') return publicUser(before);
        const after = (await tx.query(`UPDATE "user" SET status='Disabled',disabled_reason=$2,
          tokens_valid_after=GREATEST(tokens_valid_after,floor(extract(epoch FROM clock_timestamp()))::bigint)
          WHERE user_id=$1 RETURNING *`,[id,reason])).rows[0];
        await db.auditChanges(tx,{entityId:id,agentId:actor.userId,before:publicUser(before),after:publicUser(after),fields:['status','disabledReason']});
        const job = await tx.query(`INSERT INTO identity_job(kind,actor_id,user_id) VALUES('DISABLE',$1,$2) RETURNING job_id`,[actor.userId,id]);
        queued(job.rows[0]?.job_id);
        return publicUser(after);
      });
    },
    async revoke(tx,id,actorId,event) {
      await tx.query(`UPDATE "user" SET tokens_valid_after=GREATEST(tokens_valid_after,
        floor(extract(epoch FROM clock_timestamp()))::bigint) WHERE user_id=$1`,[id]);
      const job = await tx.query(`INSERT INTO identity_job(kind,actor_id,user_id) VALUES('SIGN_OUT',$1,$2) RETURNING job_id`,[actorId,id]);
      await db.writeAudit(tx,{crudAction:'Create',entityId:id,agentId:actorId || 'system:auth',afterValue:{event}});
      return job.rows[0]?.job_id;
    }
  };
}
module.exports = { createUsers };
