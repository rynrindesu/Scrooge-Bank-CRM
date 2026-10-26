'use strict';
// Presigned upload URLs (IDT-92/93). Signing happens offline, so no S3 is needed.
// The explicit local endpoint and dummy keys keep any AWS profile on the machine out of it.
process.env.SERVICE_NAME = 'documents-service';
process.env.AWS_REGION = 'ap-southeast-1';
process.env.DOCUMENTS_BUCKET = 'crm-client-documents-test';
process.env.S3_ENDPOINT = 'http://localhost:9090';
process.env.S3_ACCESS_KEY_ID = 'local';
process.env.S3_SECRET_ACCESS_KEY = 'local';
process.env.UPLOAD_URL_TTL_SECONDS = '120';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStorage, uploadKey } = require('../../src/storage');

test('the upload URL is signed for exactly this job\'s key and expires with the TTL', async () => {
  const key = uploadKey('aaaaaaaa-aaaa-4aaa-8aaa-000000000001');
  const before = Date.now();
  const { url, expiresAt } = await createStorage().presignUpload(key);
  const parsed = new URL(url);
  assert.equal(parsed.pathname, `/crm-client-documents-test/${key}`);
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '120');
  const expiry = Date.parse(expiresAt);
  assert.ok(expiry >= before + 120000 && expiry <= Date.now() + 120000);
});

test('the URL carries no checksum, so a browser can PUT any file to it', async () => {
  // A signed x-amz-checksum-crc32 would be the checksum of an empty body, and
  // S3 would reject the real upload. The browser can't compute one either.
  const { url } = await createStorage().presignUpload(uploadKey('aaaaaaaa-aaaa-4aaa-8aaa-000000000002'));
  const params = [...new URL(url).searchParams.keys()].map((k) => k.toLowerCase());
  assert.deepEqual(params.filter((k) => k.includes('checksum')), []);
});

test('the view URL is a short-lived GET of exactly this key, shown inline', async () => {
  const key = uploadKey('aaaaaaaa-aaaa-4aaa-8aaa-000000000003');
  const { url, expiresAt } = await createStorage().presignView(key);
  const parsed = new URL(url);
  assert.equal(parsed.pathname, `/crm-client-documents-test/${key}`);
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(parsed.searchParams.get('response-content-disposition'), 'inline');
  assert.ok(Date.parse(expiresAt) > Date.now());
});
