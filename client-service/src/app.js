'use strict';

const express = require('express');
const shared = require('@crm/shared');
const { createClients } = require('./clients/service');
const { createClientsController } = require('./clients/controller');
const { createClientsRouter, createAccountsRouter, createAdminClientsRouter } = require('./clients/routes');
const { createAuditLogs, auditLogsQuery } = require('./audit/audit-logs');

// verifier/checkActive/callService are injectable for tests; production uses shared
// Cognito verification, the User Service status check and real service calls.
function createApp({ db = shared, verifier, checkActive, storage, callService } = {}) {
  const app = express();
  const clients = createClients(db, storage, { ...(callService && { callService }) });
  const controller = createClientsController(clients);
  const auditLogs = createAuditLogs({ withTransaction: db.withTransaction, writeAudit: shared.writeAudit }, 'clients.audit_log');
  app.disable('x-powered-by');
  app.use(shared.cors());
  app.use(shared.requestId());
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', shared.health());
  app.use(express.json({ limit: '16kb' }));
  app.use(shared.authenticate({
    activeCacheSeconds: 0,
    // An internal service may read a client's profile: the transaction-service access check asks who the client
    // is assigned to. Documents Service creates clients from onboarding jobs (Feature 6 confirm, Path 2).
    // Every other route still rejects service tokens.
    serviceRoutes: [
      { method: 'GET', path: '/api/clients/:clientId' },
      { method: 'POST', path: '/api/clients' }
    ],
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive })
  }));

  app.use('/api/clients', createClientsRouter(controller));
  app.use('/api/accounts', createAccountsRouter(controller));
  // IDT-125: this service's audit trail, for the Admin Audit page (under the ALB's /api/admin/clients* rule).
  app.get('/api/admin/clients/audit-logs', shared.requireRole('Admin'), async (req, res) =>
    res.json(await auditLogs.list(req.user, auditLogsQuery(req.query))));
  app.use('/api/admin/clients', createAdminClientsRouter(controller));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
