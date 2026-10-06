'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogger } = require('../logging');
const { runWithContext } = require('../context');

function capture(opts = {}) {
  const lines = [];
  const logger = createLogger({ service: 'test-service', write: (l) => lines.push(JSON.parse(l)), ...opts });
  return { logger, lines };
}

test('writes the standard fields', () => {
  const { logger, lines } = capture();
  logger.info('hello', { clientCount: 3 });
  assert.equal(lines[0].level, 'info');
  assert.equal(lines[0].service, 'test-service');
  assert.equal(lines[0].message, 'hello');
  assert.equal(lines[0].clientCount, 3);
  assert.ok(lines[0].timestamp);
});

test('adds requestId and userId from context', () => {
  const { logger, lines } = capture();
  runWithContext({ requestId: 'abc', userId: 'u1' }, () => logger.info('in request'));
  assert.equal(lines[0].requestId, 'abc');
  assert.equal(lines[0].userId, 'u1');
});

test('redacts sensitive keys, including nested ones (STD-LOG-04)', () => {
  const { logger, lines } = capture();
  logger.info('login', { password: 'p', headers: { Authorization: 'Bearer x' }, client: { nric: 'S1234567A', passportNumber: 'E1', dateOfBirth: '1990-01-01', city: 'SG' } });
  const line = JSON.stringify(lines[0]);
  assert.doesNotMatch(line, /S1234567A|Bearer x|1990-01-01|"E1"/);
  assert.equal(lines[0].client.city, 'SG');
});

test('respects the log level', () => {
  const { logger, lines } = capture({ level: 'warn' });
  logger.info('skip'); logger.debug('skip'); logger.warn('keep'); logger.error('keep');
  assert.equal(lines.length, 2);
});

test('extra fields cannot overwrite core fields', () => {
  const { logger, lines } = capture();
  logger.info('real', { message: 'fake', level: 'debug' });
  assert.equal(lines[0].message, 'real');
  assert.equal(lines[0].level, 'info');
});

test('serialises errors', () => {
  const { logger, lines } = capture();
  logger.error('boom', new Error('broken'));
  assert.equal(lines[0].error.message, 'broken');
});
