'use strict';

const express = require('express');
const shared = require('@crm/shared');
const { createClients } = require('./clients');
const { createAccounts, validateAccountInput } = require('./accounts');
const multer = require('multer');
const { createManualClients } = require('./create-client');
const { MAX_FILE_BYTES, invalid, submissionKey, validateClientInput, validateDocument } = require('./client-input');

const receiveDocument = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 1, fieldSize: 16384, parts: 2 }
}).single('document');

function uploadDocument(req, res, next) {
  if (!req.is('multipart/form-data')) return next(new shared.AppError('VALIDATION_FAILED', 'Submit client details and an identity document using multipart/form-data.'));
  receiveDocument(req, res, error => {
    if (error) return next(new shared.AppError('VALIDATION_FAILED',
      'Upload one JPEG, PNG or PDF of 5 MB or smaller, with one client payload.',
      [{ field: 'document', issue: 'Check the file size and upload format.' }]));
    next();
  });
}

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
function createApp({ db = shared, verifier, checkActive, storage } = {}) {
  const app = express();
  const clients = createClients(db);
  const accounts = createAccounts(db);
  const createManual = createManualClients(db, storage);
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
      if (!['page', 'pageSize'].includes(field)) {
        throw new shared.AppError(
          'VALIDATION_FAILED', `Unsupported query parameter: ${field}`
        );
      }
    }
    const page = integerParameter(req.query.page, 'page', 1, 1, Number.MAX_SAFE_INTEGER);
    const pageSize = integerParameter(req.query.pageSize, 'pageSize', 20, 1, 100);
    if (!Number.isSafeInteger((page - 1) * pageSize)) {
      throw new shared.AppError('VALIDATION_FAILED', 'Page is too large');
    }
    res.json(await clients.listAssigned(req.user.userId, { page, pageSize }));
  });

  app.get('/api/clients/:clientId', shared.requireRole('Agent'), async (req, res) => {
    const clientId = clientIdParameter(req.params.clientId);
    res.json(await clients.getAssigned(req.user.userId, clientId));
  });

  app.get('/api/clients/:clientId/accounts', shared.requireRole('Agent'), async (req, res) => {
    if (Object.keys(req.query).length) invalid('query', 'Query parameters are not accepted.');
    const clientId = clientIdParameter(req.params.clientId).toLowerCase();
    res.json(await accounts.list({ clientId, agentId: req.user.userId }));
  });

  app.post('/api/clients/:clientId/accounts', shared.requireRole('Agent'), async (req, res) => {
    if (Object.keys(req.query).length) invalid('query', 'Query parameters are not accepted.');
    if (!req.is('application/json')) invalid('payload', 'Submit account details as application/json.');
    const clientId = clientIdParameter(req.params.clientId).toLowerCase();
    const idempotencyKey = submissionKey(req.get('Idempotency-Key'));
    const input = validateAccountInput(req.body);
    res.status(201).json(await accounts.create({ clientId, agentId: req.user.userId, input, idempotencyKey }));
  });

  app.post('/api/clients', shared.requireRole('Agent'), (req, res, next) => {
    req.submissionKey = submissionKey(req.get('Idempotency-Key'));
    next();
  }, uploadDocument, async (req, res) => {
    if (Object.keys(req.query).length) invalid('query', 'Query parameters are not accepted.');
    if (Object.keys(req.body || {}).some(field => field !== 'payload') || typeof req.body?.payload !== 'string') {
      invalid('payload', 'Provide one JSON client payload.');
    }
    let raw;
    try { raw = JSON.parse(req.body.payload); }
    catch { invalid('payload', 'Client details must be valid JSON.'); }
    const document = validateDocument(req.file);
    const input = validateClientInput(raw);
    const result = await createManual({ agentId: req.user.userId,
      idempotencyKey: req.submissionKey, input, file: req.file, document });
    res.status(201).json(result);
  });

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
