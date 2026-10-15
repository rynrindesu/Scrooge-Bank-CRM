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
function createApp({ db = shared, verifier, checkActive, clientAccess } = {}) {
  const { createIngestionBatchRoutes } = require('./routes/ingestion-batches');
  const batches = createIngestionBatchRoutes({ db });
  const { createTransactionRoutes } = require('./routes/transactions');
  const transactions = createTransactionRoutes({ db, ...(clientAccess && { clientAccess }) });
  const app = express();
  app.disable('x-powered-by');
  app.use(shared.cors());
  app.use(shared.requestId());
  app.get('/health', shared.health());
  app.use(express.json({ limit: '16kb' }));
  app.use(shared.authenticate({
    // Routes that accept service tokens go here, e.g. { method: 'GET', path: '/api/clients/:clientId/transactions' }.
    serviceRoutes: [],
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive }),
  }));

  // Feature routes are registered here, each wrapped in shared.asyncHandler().
  app.get('/api/admin/ingestion-batches', shared.requireRole('Admin'), shared.asyncHandler(batches.list));
  app.get('/api/admin/ingestion-batches/:batchId', shared.requireRole('Admin'), shared.asyncHandler(batches.detail));
  app.get('/api/admin/transactions', shared.requireRole('Admin'), shared.asyncHandler(transactions.list));
  app.get('/api/transactions/:transactionId', shared.requireRole('Agent'), shared.asyncHandler(transactions.detail));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
