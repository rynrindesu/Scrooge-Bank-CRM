'use strict';
// Checks the API's security headers, which the ALB sets in infrastructure/compute.yaml.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const compute = fs.readFileSync(path.join(root, 'infrastructure/compute.yaml'), 'utf8').replace(/\r\n/g, '\n');
const listener = (name) => compute.slice(compute.indexOf(`  ${name}:\n`), compute.indexOf('DefaultActions:', compute.indexOf(`  ${name}:\n`)));

test('the HTTPS listener sets the security headers and hides the Server header', () => {
  const https = listener('HttpsListener');
  assert.match(https, /routing\.http\.response\.server\.enabled, Value: 'false'/);
  assert.match(https, /strict_transport_security\.header_value, Value: max-age=31536000; includeSubDomains/);
  assert.match(https, /x_content_type_options\.header_value, Value: nosniff/);
  assert.match(https, /x_frame_options\.header_value, Value: DENY/);
  assert.match(https, /content_security_policy\.header_value, Value: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"/);
});

test('the HTTP redirect listener hides the Server header too', () => {
  assert.match(listener('HttpListener'), /routing\.http\.response\.server\.enabled, Value: 'false'/);
});

test('every service hides X-Powered-By', () => {
  for (const service of ['user', 'client', 'transaction', 'scoring', 'interaction', 'documents']) {
    const app = fs.readFileSync(path.join(root, `${service}-service/src/app.js`), 'utf8');
    assert.match(app, /app\.disable\('x-powered-by'\)/, service);
  }
});
