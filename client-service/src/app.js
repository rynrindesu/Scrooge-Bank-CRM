'use strict';

const express = require('express');
const shared = require('@crm/shared');
const { createClients } = require('./clients/service');
const { createClientsController } = require('./clients/controller');
const { createClientsRouter } = require('./clients/routes');

// verifier/checkActive are injectable for tests; production uses shared Cognito
// verification and the authenticated User Service status check.
function createApp({ db = shared, verifier, checkActive, storage } = {}) {
  const app = express();
  const clients = createClients(db, storage);
  const controller = createClientsController(clients);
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
    serviceRoutes: [],
    ...(verifier && { verifier }),
    ...(checkActive && { checkActive })
  }));

  app.use('/api/clients', createClientsRouter(controller));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
