'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { validateClientInput, validateDocument, submissionKey, MAX_FILE_BYTES } = require('../src/client-input');
const { createDocumentStorage } = require('../src/document-storage');
const { image, input } = require('./creation-fixtures');
const now = new Date('2026-10-13T12:00:00Z');

test('creation normalizes optional names, email and phone without inferring nationality', () => {
  const result = validateClientInput(input({ fullName: ' 李 明 ', email: 'Example@EXAMPLE.TEST', phoneNumber: '+65 9111-2222' }), now);
  assert.equal(result.fullName, '李 明');
  assert.equal(result.firstName, null);
  assert.equal(result.nationality, null);
  assert.equal(result.email, 'example@example.test');
  assert.equal(result.phoneNumber, '+6591112222');
});

test('validation rejects untrusted ownership/status/storage fields and incomplete identity/employment', () => {
  for (const overrides of [
    { assignedAgentId: 'someone' }, { createdBy: 'someone' }, { status: 'Active' },
    { verificationStatus: 'Verified' }, { uploadedBy: 'someone' }, { bucketName: 'other' },
    { onboardingJobId: 'job' }, { reviewed: false }, { reviewed: 'true' },
    { fullName: '' }, { firstName: [] }, { dateOfBirth: '2000-02-30' },
    { dateOfBirth: '2020-01-01' }, { dateOfBirth: '1900-01-01' },
    { identityType: 'Passport', identityNumber: 'A1234567' },
    { identityType: 'Passport', identityNumber: 'A1234567', nationality: 'UTO', expiryDate: '2020-01-01' },
    { identityNumber: 'bad' }, { employmentStatus: 'Employed' },
    { email: 'invalid' }, { phoneNumber: '6591112222' }, { postalCode: 'ABCDEF' }
  ]) {
    assert.throws(() => validateClientInput(input(overrides), now), { code: 'VALIDATION_FAILED' }, JSON.stringify(overrides));
  }
  assert.throws(() => submissionKey(undefined), { code: 'VALIDATION_FAILED' });
  assert.equal(validateClientInput(input({ identityType: 'Passport', identityNumber: 'A1234567',
    nationality: 'UTO', expiryDate: '2030-01-01' }), now, { hasDocument: true }).expiryDate, '2030-01-01');
  assert.equal(validateClientInput(input({ dateOfBirth: '2008-10-13' }), now).dateOfBirth, '2008-10-13');
});

test('documents use bytes for type, size and checksum; missing, oversized and unsupported files fail', () => {
  const document = validateDocument({ buffer: image, mimetype: 'text/plain' });
  assert.equal(document.contentType, 'image/png');
  assert.equal(document.sizeBytes, image.length);
  assert.equal(document.sha256, createHash('sha256').update(image).digest('hex'));
  for (const buffer of [Buffer.alloc(0), Buffer.from('<script>bad</script>'), image.subarray(0, 20), Buffer.alloc(MAX_FILE_BYTES + 1)]) {
    assert.throws(() => validateDocument({ buffer }), { code: 'VALIDATION_FAILED' });
  }
  assert.throws(() => validateDocument(), { code: 'VALIDATION_FAILED' });
});

test('S3 uploads are conditional and return trusted bucket/key/version', async () => {
  const document = validateDocument({ buffer: image });
  const calls = [];
  const storage = createDocumentStorage({ bucket: 'test-only', client: { send: async command => {
    calls.push(command.input); return { VersionId: 'version-1' };
  } } });
  const result = await storage.ensureUploaded({ objectKey: 'manual/test.png', bytes: image, document });
  assert.equal(result.bucketName, 'test-only');
  assert.equal(result.objectVersionId, 'version-1');
  assert.equal(result.uploadedAt, null);
  assert.equal(calls[0].IfNoneMatch, '*');
  assert.equal(calls[0].Metadata.sha256, document.sha256);
  assert.equal(calls[0].ChecksumSHA256, Buffer.from(document.sha256, 'hex').toString('base64'));
});

test('S3 retry verifies existing metadata and rejects mismatched or uncertain uploads', async () => {
  const document = validateDocument({ buffer: image });
  let mismatch = false;
  const storage = createDocumentStorage({ bucket: 'test-only', client: { send: async command => {
    if (command.constructor.name === 'PutObjectCommand') throw { $metadata: { httpStatusCode: 412 } };
    return { ContentLength: document.sizeBytes, ContentType: document.contentType,
      Metadata: { sha256: mismatch ? 'wrong' : document.sha256 }, LastModified: new Date('2026-01-01') };
  } } });
  const request = { objectKey: 'manual/test.png', bytes: image, document };
  assert.equal((await storage.ensureUploaded(request)).uploadedAt.toISOString(), '2026-01-01T00:00:00.000Z');
  mismatch = true;
  await assert.rejects(storage.ensureUploaded(request), { code: 'IDEMPOTENCY_CONFLICT' });
  const failed = createDocumentStorage({ bucket: 'test-only', client: { send: async () => { throw new Error('secret details'); } } });
  await assert.rejects(failed.ensureUploaded(request), { code: 'DEPENDENCY_UNAVAILABLE', message: 'Document upload could not be confirmed. Retry the same submission.' });
  await assert.rejects(createDocumentStorage({ bucket: '' }).ensureUploaded(request), { code: 'DEPENDENCY_UNAVAILABLE' });
});


test('passport expiry is required only with an attachment; unattached expiry is rejected', () => {
  const passport = input({ identityType: 'Passport', identityNumber: 'A1234567', nationality: 'UTO' });
  assert.equal(validateClientInput(passport, now).expiryDate, null);
  assert.throws(() => validateClientInput(passport, now, { hasDocument: true }), { code: 'VALIDATION_FAILED' });
  assert.throws(() => validateClientInput({ ...passport, expiryDate: '2030-01-01' }, now), { code: 'VALIDATION_FAILED' });
});
