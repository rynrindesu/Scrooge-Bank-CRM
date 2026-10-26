'use strict';
const express = require('express');
const shared = require('@crm/shared');
const { AppError } = shared;
const v = require('./validation');
const { createUsers } = require('./users');
const { createJobs } = require('./jobs');
const { createAuth } = require('./auth');
const { accessAllowed,publicUser } = require('./policy');
function createApp({db=shared,identity,config,verifier,notifyIdentityJob}={}) {
  const users = createUsers(db,{notifyJob:notifyIdentityJob}), jobs = createJobs(db,identity), auth = createAuth(db,identity,users,config);
  const app = express();
  app.disable('x-powered-by');
  // Only trust the configured ALB subnets; walk X-Forwarded-For from the right.
  // Empty locally means client-supplied forwarding headers remain untrusted.
  app.set('trust proxy', config.trustedProxyCidrs || []);
  app.use(shared.cors());
  app.use(shared.requestId());
  app.use((req,res,next) => { res.set('Cache-Control','no-store'); next(); });
  app.get('/health',shared.health());
  app.use(express.json({limit:'16kb'}));
  const publicPost = (path,label,handler,limit) => app.post(path,async (req,res) => {
    await auth.rate(req,label,limit); res.json(await handler(req.body));
  });
  // Login/recovery cannot require an existing access token. All user routes below do.
  publicPost('/api/auth/login','login',body => auth.login(body));
  publicPost('/api/auth/token','token',body => auth.exchange(body));
  publicPost('/api/auth/refresh','refresh',body => auth.refresh(body),120);
  publicPost('/api/auth/reset-password','recovery',body => auth.forgot(body),10);
  app.put('/api/auth/reset-password',async (req,res) => {
    await auth.rate(req,'recovery-complete',10); res.json(await auth.reset(req.body));
  });
  app.use(shared.authenticate({ ...(verifier && {verifier}), activeCacheSeconds:0,
    serviceRoutes:[{method:'GET',path:'/api/users/:userId'}],
    checkActive:async (id,{payload}) => {
      const row = (await db.query(`SELECT u.*, EXISTS(SELECT 1 FROM identity_job j
        WHERE j.user_id=u.user_id AND j.kind IN ('DISABLE','SIGN_OUT') AND j.state='Pending') AS auth_sync_pending
        FROM "user" u WHERE u.user_id=$1`,[id])).rows[0];
      return !row?.auth_sync_pending && accessAllowed(row,payload);
    }
  }));
  app.post('/api/auth/logout',shared.requireRole('Admin','Agent'),async (req,res) => res.json(await auth.logout(req.user)));
  // Keep this before /api/users/:userId; its service-token pattern also matches here.
  app.get('/api/users/audit-logs',shared.requireRole('Admin'),
    shared.listAuditLogs({getPool:() => db.getPool()}));
  app.get('/api/users/audit-actors',shared.requireRole('Admin'),async (req,res) =>
    res.json(await users.auditActors(req.user,req.query)));
  app.put('/api/users/me/password',shared.requireRole('Admin','Agent'),async (req,res) =>
    res.json(await auth.change(req.user,req.headers.authorization.trim().split(/\s+/)[1],req.body)));
  app.get('/api/users/me',shared.requireRole('Admin','Agent'),async (req,res) => res.json(await users.get(req.user,req.user.userId)));
  app.put('/api/users/me',shared.requireRole('Admin','Agent'),async (req,res) => res.json(await users.update(req.user,req.user.userId,req.body)));
  app.get('/api/users/operations/:jobId',shared.requireRole('Admin'),async (req,res) =>
    res.json(await jobs.status(req.user,v.uuid(req.params.jobId,'jobId'))));
  app.post('/api/users',shared.requireRole('Admin'),async (req,res) => {
    const input = v.createInput(req.body);
    const key = v.text(req.get('Idempotency-Key'),'Idempotency-Key',128,8);
    const reserved = await users.queueCreate(req.user,input,`${req.user.userId}:${key}`);
    const job = await jobs.processJob(reserved.job_id);
    if (job?.state === 'Complete') {
      const user = await users.row(db,job.user_id);
      return res.status(201).json(publicUser(user));
    }
    res.status(202).json({jobId:reserved.job_id,status:'Pending',statusUrl:`/api/users/operations/${reserved.job_id}`});
  });
  app.get('/api/users',shared.requireRole('Admin'),async (req,res) => res.json(await users.list(req.user,req.query)));
  app.get('/api/users/:userId',async (req,res) => {
    const id = v.uuid(req.params.userId);
    if (req.caller.type === 'service') {
      if (!req.caller.scopes.includes('crm/internal')) throw new AppError('FORBIDDEN','Internal scope is required');
      const user = await users.row(db,id);
      const pending = (await db.query(`SELECT 1 FROM identity_job WHERE user_id=$1
        AND kind IN ('DISABLE','SIGN_OUT') AND state='Pending' LIMIT 1`,[id])).rowCount > 0;
      return res.json({userId:id,status:user.status,role:user.role,isRootAdmin:user.is_root_admin,
        tokensValidAfter:Number(user.tokens_valid_after),credentialsValidAfter:Number(user.credentials_valid_after || 0),authSyncPending:pending});
    }
    res.json(await users.get(req.user,id));
  });
  app.put('/api/users/:userId/disable',shared.requireRole('Admin'),async (req,res) =>
    res.json(await users.disable(req.user,v.uuid(req.params.userId),req.body)));
  app.put('/api/users/:userId',shared.requireRole('Admin','Agent'),async (req,res) =>
    res.json(await users.update(req.user,v.uuid(req.params.userId),req.body)));
  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return {app,users,jobs};
}
module.exports = { createApp };
