'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { createServer } = require('../server');
const { resetConfigForTests } = require('../config');

const app = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ status: 'ok' }));
};

function withEnv(t, values) {
  const before = { LISTEN_PROTOCOL: process.env.LISTEN_PROTOCOL, SERVICE_NAME: process.env.SERVICE_NAME };
  Object.assign(process.env, values);
  resetConfigForTests();
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetConfigForTests();
  });
}

async function start(t) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { server, port: server.address().port };
}

// Like the ALB, the client does not validate the target's certificate.
function getHttps(port) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port, path: '/health', rejectUnauthorized: false }, (res) => {
      const cert = res.socket.getPeerCertificate();
      const protocol = res.socket.getProtocol();
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body), cert, protocol }));
    });
    req.on('error', reject);
  });
}

test('serves plain HTTP when LISTEN_PROTOCOL is unset (local runs and tests)', async (t) => {
  withEnv(t, {});
  delete process.env.LISTEN_PROTOCOL;
  resetConfigForTests();
  const { server, port } = await start(t);
  assert.ok(!(server instanceof https.Server));
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/health' }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 200);
});

test('LISTEN_PROTOCOL=HTTPS serves TLS with a self-signed certificate for the service', async (t) => {
  withEnv(t, { LISTEN_PROTOCOL: 'https', SERVICE_NAME: 'client-service' });
  const { server, port } = await start(t);
  assert.ok(server instanceof https.Server);
  const { status, body, cert, protocol } = await getHttps(port);
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'ok' });
  assert.match(protocol, /^TLSv1\.[23]$/);
  assert.equal(cert.subject.CN, 'client-service');
  assert.equal(cert.issuer.CN, 'client-service');
  assert.equal(cert.subjectaltname, 'DNS:client-service');
  assert.equal(cert.bits, 2048);
  assert.ok(new Date(cert.valid_from) <= new Date());
  assert.ok(new Date(cert.valid_to) > new Date(Date.now() + 300 * 24 * 60 * 60 * 1000));
});

test('every server gets its own key', async (t) => {
  withEnv(t, { LISTEN_PROTOCOL: 'HTTPS', SERVICE_NAME: 'client-service' });
  const first = await getHttps((await start(t)).port);
  const second = await getHttps((await start(t)).port);
  assert.notEqual(first.cert.fingerprint256, second.cert.fingerprint256);
  assert.notEqual(first.cert.modulus, second.cert.modulus);
});

test('an unknown LISTEN_PROTOCOL fails at startup instead of serving the wrong protocol', (t) => {
  withEnv(t, { LISTEN_PROTOCOL: 'TLS' });
  assert.throws(() => createServer(app), /LISTEN_PROTOCOL must be HTTP or HTTPS/);
});
