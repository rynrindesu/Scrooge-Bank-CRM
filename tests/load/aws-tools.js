'use strict';
/** Shared helpers for the load-test scripts: stack exports, Data API calls, TOTP and local files. */
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const REGION = 'ap-southeast-1';
const LOCAL_DIR = path.join(__dirname, '.local');
const USERS_FILE = path.join(LOCAL_DIR, 'users.json');
const execute = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function aws(args, input) {
  const command = [...args, '--region', REGION, '--output', 'json'];
  let file;
  if (input) {
    // A file avoids Windows quoting problems and keeps the SQL out of the process list.
    file = path.join(os.tmpdir(), `crm-load-${crypto.randomUUID()}.json`);
    fs.writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
    command.push('--cli-input-json', `file://${file.replace(/\\/g, '/')}`);
  }
  try {
    const { stdout } = await execute('aws', command, {
      env: { ...process.env, AWS_CLI_FILE_ENCODING: 'UTF-8' },
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim() ? JSON.parse(stdout) : {};
  } finally {
    if (file) fs.rmSync(file, { force: true });
  }
}

let exportsCache;
async function stackExport(name) {
  exportsCache ||= Object.fromEntries((await aws(['cloudformation', 'list-exports'])).Exports.map((e) => [e.Name, e.Value]));
  if (!exportsCache[name]) throw new Error(`Stack export ${name} not found`);
  return exportsCache[name];
}

const SCHEMA_SECRETS = {
  users: 'crm-database-UsersDbSecretArn',
  clients: 'crm-database-ClientsDbSecretArn',
  transactions: 'crm-database-TransactionsDbSecretArn',
  interactions: 'crm-database-InteractionsDbSecretArn',
};

/** Runs one statement as that schema's own <schema>_svc user. Retries while Aurora wakes up. */
async function runSql(schema, sql, { records = false } = {}) {
  const input = {
    resourceArn: await stackExport('crm-database-ClusterArn'),
    secretArn: await stackExport(SCHEMA_SECRETS[schema]),
    database: 'postgres',
    sql,
    ...(records && { formatRecordsAs: 'JSON' }),
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await aws(['rds-data', 'execute-statement'], input);
      return records ? JSON.parse(result.formattedRecords || '[]') : result;
    } catch (error) {
      const text = String(error.stderr || error.message);
      if (attempt >= 8 || !/DatabaseResuming|Communications link|ThrottlingException|TooManyRequests/i.test(text)) {
        // Not the SQL: errors from Postgres can quote row values.
        throw new Error(`SQL failed on ${schema}: ${text.split('\n').find((line) => line.includes('error occurred')) || 'see AWS CLI output'}`);
      }
      await sleep(attempt * 5000);
    }
  }
}

async function inPool(items, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await work(items[index], index);
    }
  }));
}

function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of text.replace(/=+$/, '').toUpperCase()) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error('Invalid base32');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = bits.match(/.{8}/g) || [];
  return Buffer.from(bytes.map((byte) => parseInt(byte, 2)));
}

/** RFC 6238 six-digit code, as an authenticator app would generate it. */
function totp(secret, nowMs = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 30000)));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function readUsers() {
  if (!fs.existsSync(USERS_FILE)) return {};
  return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
}

function writeLocal(file, text) {
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  fs.writeFileSync(path.join(LOCAL_DIR, file), text, { mode: 0o600 });
}

module.exports = { REGION, aws, stackExport, runSql, inPool, sleep, totp, readUsers, writeLocal };
