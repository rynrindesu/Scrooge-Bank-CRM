'use strict';
/**
 * npm run test:integration: starts the Postgres from lambdas/extraction/test-env
 * (team setup SQL + our migrations, as documents_svc), runs tests/integration
 * against it, then stops and wipes it, even if tests fail.
 * Needs Docker Desktop running. Pass --keep to leave the container up afterwards.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { logger } = require('@crm/shared');

const ROOT = path.join(__dirname, '..');
const COMPOSE = ['compose', '-f', path.join(ROOT, 'lambdas', 'extraction', 'test-env', 'docker-compose.yml')];

const TEST_ENV = {
  SERVICE_NAME: 'documents-service',
  AWS_REGION: 'ap-southeast-1',
  LOG_LEVEL: 'warn',
  DB_HOST: 'localhost',
  DB_PORT: '5432',
  DB_NAME: 'postgres',
  DB_SCHEMA: 'documents',
  DB_POOL_MAX: '2',
  DB_SECRET_ARN: 'local:DB_SECRET_JSON',
  DB_SECRET_JSON: JSON.stringify({ username: 'documents_svc', password: 'localdev' }),
};

function run(cmd, args, env = process.env) {
  return spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, env }).status;
}

function main() {
  const keep = process.argv.includes('--keep');
  if (run('docker', [...COMPOSE, 'up', '-d', '--wait', 'postgres']) !== 0)
    throw new Error('Could not start test-env (is Docker Desktop running, and is port 5432 free?)');
  let status = 1;
  try {
    status = run(process.execPath, ['--test', 'tests/integration/**/*.test.js'], { ...process.env, ...TEST_ENV });
  } finally {
    if (!keep) run('docker', [...COMPOSE, 'down', '-v']);
  }
  process.exitCode = status;
}

try {
  main();
} catch (err) {
  logger.error('Integration tests could not run', err);
  process.exitCode = 1;
}
