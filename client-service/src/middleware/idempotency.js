'use strict';

const { invalid } = require('../validation/params');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function submissionKey(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    invalid('Idempotency-Key', 'A submission UUID is required.');
  }
  return value.toLowerCase();
}

function requireSubmissionKey(req, res, next) {
  req.submissionKey = submissionKey(req.get('Idempotency-Key'));
  next();
}

module.exports = { submissionKey, requireSubmissionKey };
