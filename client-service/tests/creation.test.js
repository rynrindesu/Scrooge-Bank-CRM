'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { validateClientInput } = require('../src/clients/validation');
const { validateDocument, MAX_FILE_BYTES } = require('../src/documents/service');
const { submissionKey } = require('../src/middleware/idempotency');
const { createDocumentStorage } = require('../src/documents/storage');
const { image, input } = require('./creation-fixtures');
const now = new Date('2026-10-13T12:00:00Z');

test('creation normalizes optional names, email and phone', () => {
  const result = validateClientInput(input({ fullName: ' 李 明 ', email: 'Example@EXAMPLE.TEST', phoneNumber: '+65 9111-2222' }), now);
  assert.equal(result.fullName, '李 明');
  assert.equal(result.firstName, null);
  assert.equal(result.email, 'example@example.test');
  assert.equal(result.phoneNumber, '+6591112222');
});

test('an NRIC client never stores an expiry date', () => {
  assert.equal(validateClientInput(input({ expiryDate: '2030-01-01' }), now).expiryDate, null);
  assert.equal(validateClientInput(input({ expiryDate: '2020-01-01' }), now).expiryDate, null);
});

test('nationality is required for NRIC and passport clients alike', () => {
  for (const identity of [{}, { identityType: 'Passport', identityNumber: 'A1234567', expiryDate: '2030-01-01' }]) {
    for (const nationality of ['', undefined, null]) {
      assert.throws(() => validateClientInput(input({ ...identity, nationality }), now),
        error => error.details?.[0]?.field === 'nationality' && error.details[0].issue === 'Nationality is required.');
    }
  }
});

test('an 8-digit Singapore number without a country code is stored with +65', () => {
  assert.equal(validateClientInput(input({ phoneNumber: '9111 2222' }), now).phoneNumber, '+6591112222');
  assert.equal(validateClientInput(input({ phoneNumber: '6123-4567' }), now).phoneNumber, '+6561234567');
  // Not a Singapore number pattern, so a country code is still required.
  for (const phoneNumber of ['12345678', '911122223', '+65']) {
    assert.throws(() => validateClientInput(input({ phoneNumber }), now), error => error.details?.[0]?.field === 'phoneNumber');
  }
});

test('names are stored in capitals, as printed on the identity document', () => {
  const result = validateClientInput(input({ fullName: ' Nur Aisyah binte Rahman ', firstName: 'Nur Aisyah', lastName: 'rahman' }), now);
  assert.equal(result.fullName, 'NUR AISYAH BINTE RAHMAN');
  assert.equal(result.firstName, 'NUR AISYAH');
  assert.equal(result.lastName, 'RAHMAN');
  assert.equal(validateClientInput(input({ fullName: 'Raj Kumar s/o Subramaniam' }), now).fullName, 'RAJ KUMAR S/O SUBRAMANIAM');
  // Other text fields keep the case they were entered in.
  assert.equal(validateClientInput(input({ occupation: 'Software Engineer' }), now).occupation, 'Software Engineer');
});

test('country fields store one standard name for any spelling on the list', () => {
  for (const spelling of ['SG', 'sgp', 'singapore', 'SINGAPORE', 'Singaporean']) {
    const result = validateClientInput(input({ country: spelling, countryOfBirth: spelling, nationality: spelling }), now);
    assert.deepEqual([result.country, result.countryOfBirth, result.nationality], ['Singapore', 'Singapore', 'Singapore'], spelling);
  }
  // Passport MRZ codes from AI-assisted onboarding resolve the same way.
  assert.equal(validateClientInput(input({ identityType: 'Passport', identityNumber: 'A1234567',
    nationality: 'D', expiryDate: '2030-01-01' }), now).nationality, 'Germany');
});

test('country fields reject values that are not on the list', () => {
  for (const field of ['country', 'countryOfBirth', 'nationality']) {
    assert.throws(() => validateClientInput(input({ [field]: 'Utopia' }), now), error => {
      assert.equal(error.code, 'VALIDATION_FAILED');
      assert.deepEqual(error.details, [{ field, issue: 'Choose a country from the list.' }]);
      return true;
    }, field);
  }
});

test('the postal-code rule follows the country whatever its spelling', () => {
  assert.equal(validateClientInput(input({ country: 'sg', postalCode: '123456' }), now).country, 'Singapore');
  assert.throws(() => validateClientInput(input({ country: 'MY', postalCode: '123456' }), now),
    error => error.details[0].field === 'postalCode');
});

test('validation rejects untrusted ownership/status/storage fields and incomplete identity/employment', () => {
  for (const overrides of [
    { assignedAgentId: 'someone' }, { createdBy: 'someone' }, { status: 'Active' },
    { verificationStatus: 'Verified' }, { uploadedBy: 'someone' }, { bucketName: 'other' },
    { onboardingJobId: 'job' }, { reviewed: false }, { reviewed: 'true' },
    { fullName: '' }, { firstName: [] }, { dateOfBirth: '2000-02-30' },
    { dateOfBirth: '2020-01-01' }, { dateOfBirth: '1900-01-01' },
    { identityType: 'Passport', identityNumber: 'A1234567' },
    { identityType: 'Passport', identityNumber: 'A1234567', nationality: 'MYS', expiryDate: '2020-01-01' },
    { identityNumber: 'bad' }, { employmentStatus: 'Employed' },
    { email: 'invalid' }, { phoneNumber: '6591112222' }, { postalCode: 'ABCDEF' }
  ]) {
    assert.throws(() => validateClientInput(input(overrides), now), { code: 'VALIDATION_FAILED' }, JSON.stringify(overrides));
  }
  assert.throws(() => submissionKey(undefined), { code: 'VALIDATION_FAILED' });
  assert.equal(validateClientInput(input({ identityType: 'Passport', identityNumber: 'A1234567',
    nationality: 'MYS', expiryDate: '2030-01-01' }), now).expiryDate, '2030-01-01');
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


test('passport expiry is always required; NRICs have none', () => {
  const passport = input({ identityType: 'Passport', identityNumber: 'A1234567', nationality: 'MYS' });
  assert.throws(() => validateClientInput(passport, now), error => {
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.details[0].field, 'expiryDate');
    return true;
  });
  assert.equal(validateClientInput({ ...passport, expiryDate: '2030-01-01' }, now).expiryDate, '2030-01-01');
  assert.equal(validateClientInput(input(), now).expiryDate, null);
  assert.equal(validateClientInput(input({ expiryDate: '2030-01-01' }), now).expiryDate, null);
});

test('local storage sends signed path-style uploads to the configured S3 endpoint', async t => {
  const { createServer } = require('node:http');
  const { once } = require('node:events');
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, headers: req.headers, bytes: Buffer.concat(chunks) });
    res.writeHead(200, { ETag: '"local-test"' });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const settings = {
    S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
    AWS_ACCESS_KEY_ID: 'local-test-key', AWS_SECRET_ACCESS_KEY: 'local-test-secret',
    AWS_REGION: 'ap-southeast-1'
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const document = validateDocument({ buffer: image });
  const result = await createDocumentStorage({ bucket: 'local-documents' }).ensureUploaded({
    objectKey: 'manual/specimen.png', bytes: image, document
  });
  assert.equal(result.bucketName, 'local-documents');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.split('?')[0], '/local-documents/manual/specimen.png');
  assert.match(requests[0].headers.authorization, /Credential=local-test-key\//);
  assert.equal(requests[0].headers['if-none-match'], '*');
  assert.equal(requests[0].headers['content-type'], 'image/png');
  assert.deepEqual(requests[0].bytes, image);
});
