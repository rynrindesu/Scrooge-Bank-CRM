'use strict';
const express = require('express');
const shared = require('@crm/shared');

/**
 * Builds the Documents API. The middleware order is required by the
 * Engineering Standards: CORS before auth (STD-CORS-01), then request IDs,
 * the public health check, and token checks on everything else.
 *
 * Options are for tests only: `verifier` replaces the Cognito token check and
 * `checkActive` replaces the user-service "is this user Active?" lookup.
 */
function createApp({ verifier, checkActive } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.use(shared.cors());
  app.use(shared.requestId());
  app.get('/health', shared.health());

  // Jobs hold personal data (manual and extracted fields): never cache responses.
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use(shared.authenticate({
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive }),
  }));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
