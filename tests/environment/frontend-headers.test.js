'use strict';
// Checks the frontend's security headers in infrastructure/frontend.yaml stay strict.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, '../../infrastructure/frontend.yaml'), 'utf8').replace(/\r\n/g, '\n');
const csp = /ContentSecurityPolicy: !Sub >-\n((?: {14}.+\n)+)/.exec(template)[1].replace(/\s+/g, ' ').trim();
const directive = (name) => csp.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `));

test('the distribution uses the policy in this template, not the managed one', () => {
  assert.match(template, /ResponseHeadersPolicyId: !Ref FrontendResponseHeaders/);
  assert.doesNotMatch(template, /67f7725c-6f97-4210-82d7-5512b31e9d03/);
});

test('the CSP starts from nothing and has no unsafe sources', () => {
  assert.equal(directive('default-src'), "default-src 'none'");
  assert.equal(directive('script-src'), "script-src 'self'");
  assert.doesNotMatch(csp, /unsafe-|\*/);
});

test('the CSP allows what the app needs', () => {
  assert.match(directive('style-src'), /https:\/\/fonts\.googleapis\.com/);
  assert.match(directive('font-src'), /https:\/\/fonts\.gstatic\.com/);
  assert.match(directive('connect-src'), /\$\{ApiOrigin\}/);
  // Uploads go straight to S3, and previews are presigned S3 images or local blobs.
  assert.match(directive('connect-src'), /crm-client-documents-\$\{AWS::AccountId\}\.s3\.\$\{AWS::Region\}\.amazonaws\.com/);
  assert.match(directive('img-src'), /crm-client-documents-\$\{AWS::AccountId\}\.s3\.\$\{AWS::Region\}\.amazonaws\.com/);
  assert.match(directive('img-src'), /blob:/);
  assert.match(directive('img-src'), /data:/);
});

test('the page cannot be framed, and base and form targets stay on this site', () => {
  assert.equal(directive('frame-ancestors'), "frame-ancestors 'none'");
  assert.equal(directive('base-uri'), "base-uri 'self'");
  assert.equal(directive('form-action'), "form-action 'self'");
  assert.match(template, /FrameOption: DENY/);
});

test('COEP stays credentialless so presigned S3 previews keep loading', () => {
  assert.match(template, /Header: Cross-Origin-Embedder-Policy\n\s+Value: credentialless/);
  assert.doesNotMatch(template, /Value: require-corp/);
});

test('the other findings have their headers', () => {
  for (const header of ['Permissions-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy']) {
    assert.match(template, new RegExp(`Header: ${header}\\n`), header);
  }
  assert.match(template, /RemoveHeadersConfig:\n\s+Items:\n\s+- Header: Server\n/);
});

test('the bucket keeps AccessControl, because removing it fails every deploy of this stack', () => {
  assert.match(template, /FrontendBucket:[\s\S]*?AccessControl: Private[\s\S]*?FrontendOriginAccessControl:/);
});
