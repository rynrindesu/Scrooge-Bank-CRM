'use strict';
const express = require('express');
const shared = require('@crm/shared');
const { createScores } = require('./scores');
const { createActions } = require('./actions');
const { createClientLookup } = require('./clients');
const { createRunQueue } = require('./queue');
const v = require('./validation');

/**
 * The churn-score API (Feature 4). The crm-scoring Lambda writes the scores; this service reads them
 * and queues Admin recalculations on the Lambda's queue. The middleware order is required by the
 * Engineering Standards: CORS before auth, then request IDs, the public health check, and token checks
 * on everything else. No route accepts a service token.
 *
 * Options are for tests only: `verifier` and `checkActive` replace the Cognito token check and the
 * user-service active check, `db` the database, `findClient` the client-service lookup and
 * `queueRun` the SQS send.
 */
function createApp({ verifier, checkActive, db = shared, findClient = createClientLookup(), queueRun = createRunQueue() } = {}) {
  const scores = createScores(db);
  const actions = createActions(db);
  const app = express();
  app.disable('x-powered-by');

  app.use(shared.cors());
  app.use(shared.requestId());
  app.get('/health', shared.health());

  // Scores are client data: never cache responses.
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // 8kb: the only body with content is a logged action, whose notes may be up to 4000 characters.
  app.use(express.json({ limit: '8kb' }));
  app.use(shared.authenticate({
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive }),
  }));

  // Express 5 passes rejected promises to errorHandler, so no asyncHandler.

  // A client's current score. An Agent only sees a client assigned to them now (client-service says
  // who); another Agent's client is 404, as if it did not exist (STD-ERR-02).
  app.get('/api/clients/:clientId/churn-score', shared.requireRole('Agent', 'Admin'), async (req, res) => {
    const clientId = v.uuid(req.params.clientId, 'clientId');
    if (req.user.role === 'Agent') {
      const client = await findClient(clientId);
      if (!client || client.assignedAgentId !== req.user.userId) throw new shared.AppError('NOT_FOUND', 'Client not found');
    }
    const score = await scores.latestForClient(req.user.userId, clientId);
    if (!score) throw new shared.AppError('NOT_FOUND', 'This client has not been scored yet');
    res.json(score);
  });

  // Admin: recalculate one client now. It must exist and be Active (only Active clients are scored).
  app.post('/api/clients/:clientId/churn-score/recalculate', shared.requireRole('Admin'), async (req, res) => {
    const clientId = v.uuid(req.params.clientId, 'clientId');
    v.noInput(req);
    const client = await findClient(clientId);
    if (!client) throw new shared.AppError('NOT_FOUND', 'Client not found');
    if (client.status !== 'Active') throw new shared.AppError('INVALID_STATE', 'Only an Active client can be scored.');
    await queueRun({ requestedBy: req.user.userId, clientId, requestId: req.requestId });
    res.status(202).json({ status: 'queued' });
  });

  // Admin: recalculate every client now (the same run the nightly schedule starts).
  app.post('/api/scoring/recalculate', shared.requireRole('Admin'), async (req, res) => {
    v.noInput(req);
    await queueRun({ requestedBy: req.user.userId, requestId: req.requestId });
    res.status(202).json({ status: 'queued' });
  });

  // One Agent's clients by current score, e.g. ?riskLevel=high for the at-risk list. An Agent only
  // sees their own list; an Admin may open any Agent's.
  app.get('/api/agents/:agentId/churn-scores', shared.requireRole('Agent', 'Admin'), async (req, res) => {
    const agentId = v.uuid(req.params.agentId, 'agentId');
    if (req.user.role === 'Agent' && agentId !== req.user.userId) throw new shared.AppError('NOT_FOUND', 'Churn scores not found');
    res.json(await scores.list(req.user.userId, { agentId, ...v.listQuery(req.query) }));
  });

  // Admin: current scores across all Agents (each item names its assignedAgentId).
  app.get('/api/admin/churn-scores', shared.requireRole('Admin'), async (req, res) => {
    res.json(await scores.list(req.user.userId, v.listQuery(req.query)));
  });

  // IDT-80: an Agent completed a churn follow-up task; record what they did (the Actions Taken).
  // 201 when recorded, 200 when the same completion was already recorded (a retry).
  app.post('/api/scoring/actions', shared.requireRole('Agent'), async (req, res) => {
    const input = v.actionInput(req.body);
    const client = await findClient(input.clientId);
    if (!client || client.assignedAgentId !== req.user.userId) throw new shared.AppError('NOT_FOUND', 'Client not found');
    const { action, created } = await actions.record(req.user, input);
    res.status(created ? 201 : 200).json(action);
  });

  // Every action recorded for a client, newest first. An Agent only for a client assigned to them now.
  app.get('/api/scoring/clients/:clientId/actions', shared.requireRole('Agent', 'Admin'), async (req, res) => {
    const clientId = v.uuid(req.params.clientId, 'clientId');
    if (req.user.role === 'Agent') {
      const client = await findClient(clientId);
      if (!client || client.assignedAgentId !== req.user.userId) throw new shared.AppError('NOT_FOUND', 'Client not found');
    }
    res.json(await actions.listForClient(req.user, clientId));
  });

  // IDT-81: the clients flagged High now, with their task and the actions taken since the flag.
  // Admins see every Agent's (or one, with ?agentId=); an Agent sees their own.
  app.get('/api/scoring/flagged', shared.requireRole('Agent', 'Admin'), async (req, res) => {
    const query = v.flaggedQuery(req.query);
    if (req.user.role === 'Agent') {
      if (query.agentId && query.agentId !== req.user.userId) throw new shared.AppError('NOT_FOUND', 'Churn flags not found');
      query.agentId = req.user.userId;
    }
    res.json(await actions.flagged(req.user, query));
  });

  // Admin Audit Trail: scoring.audit_log (score reads, recalculations, follow-up tasks, actions taken).
  // The frontend already lists this alongside the other services' trails.
  app.get('/api/scoring/audit-logs', shared.requireRole('Admin'), shared.listAuditLogs({ getPool: () => db.getPool() }));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
