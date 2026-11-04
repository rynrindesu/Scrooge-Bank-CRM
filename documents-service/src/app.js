'use strict';
const express = require('express');
const shared = require('@crm/shared');
const { createJobs } = require('./jobs');
const { createStorage } = require('./storage');
const v = require('./validation');

/**
 * Builds the Documents API. The middleware order is required by the
 * Engineering Standards: CORS before auth (STD-CORS-01), then request IDs,
 * the public health check, and token checks on everything else.
 *
 * Options are for tests only: `verifier` replaces the Cognito token check,
 * `checkActive` replaces the user-service "is this user Active?" lookup and
 * `jobs` replaces the database and S3 layer, and `getPool` the audit trail's pool.
 */
function createApp({
  verifier, checkActive, jobs = createJobs({ storage: createStorage() }), getPool = () => shared.getPool(),
} = {}) {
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

  // Express 5 passes rejected promises to errorHandler, so no asyncHandler.
  app.post('/api/onboarding/jobs', shared.requireRole('Agent'), async (req, res) =>
    res.status(201).json(await jobs.create(req.user, v.createJobInput(req.body))));
  app.get('/api/onboarding/jobs', shared.requireRole('Agent', 'Admin'), async (req, res) =>
    res.json(await jobs.list(req.user, v.listJobsQuery(req.query))));
  app.get('/api/onboarding/jobs/:jobId', shared.requireRole('Agent', 'Admin'), async (req, res) =>
    res.json(await jobs.get(req.user, v.uuid(req.params.jobId, 'jobId'))));
  // The uploaded ID, shown beside the review form (short-lived S3 link).
  // ?side=back shows the back of an NRIC, when one was uploaded.
  app.get('/api/onboarding/jobs/:jobId/document', shared.requireRole('Agent', 'Admin'), async (req, res) =>
    res.json(await jobs.document(req.user, v.uuid(req.params.jobId, 'jobId'), v.documentQuery(req.query))));
  // IDT-96/97: review submit creates the client through client-service (Path 2).
  app.post('/api/onboarding/jobs/:jobId/confirm', shared.requireRole('Agent'), async (req, res) =>
    res.json(await jobs.confirm(req.user, v.uuid(req.params.jobId, 'jobId'), v.confirmJobInput(req.body))));
  app.put('/api/onboarding/jobs/:jobId/discard', shared.requireRole('Agent'), async (req, res) =>
    res.json(await jobs.discard(req.user, v.uuid(req.params.jobId, 'jobId'), v.discardJobInput(req.body))));
  app.post('/api/onboarding/jobs/:jobId/retry-extraction', shared.requireRole('Agent'), async (req, res) =>
    res.status(202).json(await jobs.retryExtraction(req.user, v.uuid(req.params.jobId, 'jobId'))));
  // IDT-125: this service's audit trail, for the Admin Audit page.
  app.get('/api/onboarding/audit-logs', shared.requireRole('Admin'), shared.listAuditLogs({ getPool }));

  app.use(shared.notFoundHandler());
  app.use(shared.errorHandler());
  return app;
}

module.exports = { createApp };
