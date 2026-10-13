'use strict';

const express = require('express');
const shared = require('@crm/shared');
const { createClients } = require('./clients');

function integerParameter(value, field, fallback, min, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new shared.AppError('VALIDATION_FAILED', `${field} must be an integer`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new shared.AppError(
      'VALIDATION_FAILED', `${field} must be between ${min} and ${max}`
    );
  }
  return number;
}

function clientIdParameter(value) {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  if (!uuid.test(value)) {
    throw new shared.AppError('VALIDATION_FAILED', 'clientId must be a UUID');
  }
  return value;
}

// verifier/checkActive are injectable for tests; production uses shared Cognito
// verification and the authenticated User Service status check.
function createApp({ db = shared, verifier, checkActive } = {}) {
  const app = express();
  const clients = createClients(db);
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

  app.get('/api/clients', shared.requireRole('Agent'), async (req, res) => {
    for (const field of Object.keys(req.query)) {
      if (!['limit', 'offset'].includes(field)) {
        throw new shared.AppError(
          'VALIDATION_FAILED', `Unsupported query parameter: ${field}`
        );
      }
    }
    const limit = integerParameter(req.query.limit, 'limit', 20, 1, 100);
    const offset = integerParameter(req.query.offset, 'offset', 0, 0, 1000000);
    res.json(await clients.listAssigned(req.user.userId, { limit, offset }));
  });

  app.get('/api/clients/:clientId', shared.requireRole('Agent'), async (req, res) => {
    const clientId = clientIdParameter(req.params.clientId);
    res.json(await clients.getAssigned(req.user.userId, clientId));
  });

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
