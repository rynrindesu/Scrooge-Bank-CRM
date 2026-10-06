'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError, errorHandler, notFoundHandler } = require('../errors');
const { createLogger } = require('../logging');
const { createReq, createRes } = require('./helpers');

const silent = createLogger({ write: () => {} });

test('AppError maps codes to statuses', () => {
  assert.equal(new AppError('VALIDATION_FAILED').status, 400);
  assert.equal(new AppError('UNAUTHENTICATED').status, 401);
  assert.equal(new AppError('DUPLICATE').status, 409);
  assert.equal(new AppError('DEPENDENCY_UNAVAILABLE').status, 503);
});

test('AppError rejects unknown codes', () => {
  assert.throws(() => new AppError('NOPE'), /Unknown error code/);
});

test('errorHandler returns the standard shape with requestId and details', () => {
  const req = createReq(); req.requestId = 'req-1';
  const res = createRes();
  const err = new AppError('VALIDATION_FAILED', 'Bad email', [{ field: 'email', issue: 'invalid format' }]);
  errorHandler({ logger: silent })(err, req, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    error: { code: 'VALIDATION_FAILED', message: 'Bad email', details: [{ field: 'email', issue: 'invalid format' }], requestId: 'req-1' },
  });
});

test('errorHandler hides unexpected error details (STD-ERR-03)', () => {
  const req = createReq(); req.requestId = 'req-2';
  const res = createRes();
  errorHandler({ logger: silent })(new Error('relation "client" does not exist'), req, res, () => {});
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error.code, 'INTERNAL_ERROR');
  assert.doesNotMatch(JSON.stringify(res.body), /relation/);
});

test('errorHandler turns invalid JSON bodies into VALIDATION_FAILED', () => {
  const res = createRes();
  errorHandler({ logger: silent })({ type: 'entity.parse.failed' }, createReq(), res, () => {});
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
});

test('notFoundHandler returns 404 NOT_FOUND', () => {
  const res = createRes();
  notFoundHandler()(createReq(), res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});
