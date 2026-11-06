'use strict';
const express = require('express');
const shared = require('@crm/shared');

/**
 * Builds the Express app. The order below is required by @crm/shared:
 * CORS before auth so preflight needs no token, notFound and error handlers last.
 *
 * `verifier` and `checkActive` are for tests. In AWS and locally the shared defaults are used
 * (Cognito token verification, and the user-service status check via USER_SERVICE_URL, or
 * AUTH_SKIP_ACTIVE_CHECK=true for local development).
 */
function createApp({ db = shared, verifier, checkActive, clientAccess, accountCurrency, ingestionQueue } = {}) {
  const { createIngestionBatchRoutes } = require('./routes/ingestion-batches');
  const batches = createIngestionBatchRoutes({ db });
  const { createTransactionRoutes } = require('./routes/transactions');
  const transactions = createTransactionRoutes({ db, ...(clientAccess && { clientAccess }), ...(accountCurrency && { accountCurrency }) });
  const { createAccountSummaryRoutes } = require('./routes/account-summaries');
  const accountSummaries = createAccountSummaryRoutes({ db });
  const { createIngestionTriggerRoutes } = require('./routes/ingestion-trigger');
  const { createIngestionQueue } = require('./lib/ingestion-queue');
  const ingestion = createIngestionTriggerRoutes({ db, queue: ingestionQueue || createIngestionQueue() });
  const { createSignalRoutes } = require('./routes/signals');
  const signals = createSignalRoutes({ db });
  // A signed-in Agent, Admin, or an internal service (e.g. the snapshot).
  const agentAdminOrService = (req, res, next) => {
    if (req.caller && req.caller.type === 'service') return next();
    return shared.requireRole('Agent', 'Admin')(req, res, next);
  };
  const app = express();
  app.disable('x-powered-by');
  app.use(shared.cors());
  app.use(shared.requestId());
  app.get('/health', shared.health());
  // Signals carries up to 100 clients with up to 100 accounts each, about 400 KB, so it needs more than
  // the default. The parser runs before authentication, so keep this to the one service route.
  app.use('/api/transactions/signals', express.json({ limit: '512kb' }));
  app.use(express.json({ limit: '16kb' }));
  app.use(shared.authenticate({
    // Routes that accept service tokens: the client snapshot reads a client's transactions, and
    // client-service asks for account totals to work out balances.
    serviceRoutes: [
      { method: 'GET', path: '/api/clients/:clientId/transactions' },
      { method: 'POST', path: '/api/transactions/account-summaries' },
      { method: 'POST', path: '/api/transactions/signals' },
    ],
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive }),
  }));

  // Feature routes are registered here, each wrapped in shared.asyncHandler().
  app.get('/api/admin/ingestion-batches', shared.requireRole('Admin'), shared.asyncHandler(batches.list));
  app.get('/api/admin/ingestion-batches/:batchId', shared.requireRole('Admin'), shared.asyncHandler(batches.detail));
  app.get('/api/admin/transactions/audit-logs', shared.requireRole('Admin'),
    shared.listAuditLogs({ getPool: () => db.getPool() }));
  app.get('/api/admin/transactions', shared.requireRole('Admin'), shared.asyncHandler(transactions.list));
  app.get('/api/clients/:clientId/transactions', agentAdminOrService, shared.asyncHandler(transactions.clientList));
  app.get('/api/clients/:clientId/transactions/summary', shared.requireRole('Agent', 'Admin'), shared.asyncHandler(transactions.summary));
  app.get('/api/accounts/:accountId/transactions', shared.requireRole('Agent', 'Admin'), shared.asyncHandler(transactions.accountList));
  app.post('/api/transactions/signals', shared.requireService(), shared.asyncHandler(signals.signals));
  app.get('/api/transactions/ingest/status', shared.requireRole('Admin'), shared.asyncHandler(batches.runStatus));
  app.get('/api/transactions/:transactionId', shared.requireRole('Agent', 'Admin'), shared.asyncHandler(transactions.detail));
  app.post('/api/transactions/ingest', shared.requireRole('Admin'), shared.asyncHandler(ingestion.trigger));
  app.post('/api/transactions/account-summaries', shared.requireService(), shared.asyncHandler(accountSummaries.summarise));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
