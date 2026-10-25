'use strict';

/**
 * LOCAL ONLY. Two small servers so the ingestion Lambda's `api` account lookup can run end to end on this computer:
 *
 *   - the REAL client-service app (POST /api/accounts/lookup, its validation and service-token check), with a fake
 *     database that answers from mock-core-banking/fixtures/accounts.json (the same accounts the `stub` mode reads)
 *   - a fake Cognito token endpoint that hands out one fixed service token
 *
 * No AWS, no Cognito, no PostgreSQL. The fake database cannot tell a real client-service from this one, so the
 * lookup's SQL itself is covered by client-service's own tests.
 */
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_PATH = path.resolve(__dirname, '../../mock-core-banking/fixtures/accounts.json');
const SERVICE_CLIENT_ID = 'local-ingestion';
const SERVICE_CLIENT_SECRET = 'local-secret';
const SERVICE_TOKEN = 'local-service-token';

/** The fixture accounts in the shape client-service answers with. */
function loadAccounts(file = FIXTURE_PATH) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).map(a => ({ accountId: a.accountId, clientId: a.clientId, accountStatus: a.accountStatus }));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/** A stand-in for the pg pool: answers client-service's lookup query from a list. Records the size of each call. */
function fixtureDb(accounts, onLookup) {
  return {
    query: async (sql, params) => {
      const wanted = new Set(params[0]);
      onLookup(wanted.size);
      return { rows: accounts.filter(a => wanted.has(a.accountId)) };
    }
  };
}

/**
 * Starts both servers. Returns their addresses, the settings the Lambda needs, `lookups` (the size of every lookup call the
 * client-service app received) and stop(). The settings are also put in process.env, because @crm/shared reads them once.
 */
async function startLocalServices({ accounts = loadAccounts(), clientServicePort, tokenPort, onLookup = () => {} } = {}) {
  clientServicePort = clientServicePort || await freePort();
  tokenPort = tokenPort || await freePort();
  const lambdaEnv = {
    ACCOUNT_LOOKUP_MODE: 'api',
    CLIENT_SERVICE_URL: `http://127.0.0.1:${clientServicePort}`,
    COGNITO_TOKEN_URL: `http://127.0.0.1:${tokenPort}/oauth2/token`,
    COGNITO_SERVICE_SCOPE: 'crm/internal',
    SERVICE_CLIENT_SECRET_ARN: 'local:SERVICE_CLIENT_SECRET_JSON',
    SERVICE_CLIENT_SECRET_JSON: JSON.stringify({ clientId: SERVICE_CLIENT_ID, clientSecret: SERVICE_CLIENT_SECRET })
  };
  // The app and the Lambda code share one @crm/shared config, read on first use, so everything is set before they start.
  Object.assign(process.env, lambdaEnv, { COGNITO_SERVICE_CLIENT_IDS: SERVICE_CLIENT_ID, DB_SCHEMA: 'clients' });

  const lookups = [];
  const { createApp } = require('../../client-service/src/app');
  const verifier = { verify: async token => {
    if (token !== SERVICE_TOKEN) throw new Error('Unknown token');
    return { client_id: SERVICE_CLIENT_ID, scope: 'crm/internal' };
  } };
  const app = createApp({
    verifier,
    checkActive: async () => true,
    db: fixtureDb(accounts, size => { lookups.push(size); onLookup(size); })
  });

  const tokenServer = http.createServer((req, res) => {
    const expected = `Basic ${Buffer.from(`${SERVICE_CLIENT_ID}:${SERVICE_CLIENT_SECRET}`).toString('base64')}`;
    req.resume();
    if (req.method !== 'POST' || req.url !== '/oauth2/token' || req.headers.authorization !== expected) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_client' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: SERVICE_TOKEN, expires_in: 3600, token_type: 'Bearer' }));
  });
  const clientServer = http.createServer(app);
  await listen(tokenServer, tokenPort);
  await listen(clientServer, clientServicePort);

  const close = server => new Promise(resolve => server.close(resolve));
  return { lambdaEnv, lookups, clientServicePort, tokenPort, stop: () => Promise.all([close(clientServer), close(tokenServer)]) };
}

module.exports = { startLocalServices, loadAccounts, FIXTURE_PATH, SERVICE_TOKEN };
