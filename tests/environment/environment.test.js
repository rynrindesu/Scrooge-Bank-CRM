'use strict';
// Run from the repo root: node --test tests/environment/environment.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createEnvironment, parseArgs, CommandError, SERVICE_STACKS, RETAINED_REPOSITORIES, RETAINED_LOG_GROUPS, COMPUTE_STACK,
} = require('../../infrastructure/scripts/environment');

const SHA = 'a'.repeat(40);
const REQUIRED = ['crm-iam', 'crm-network', 'crm-security', 'crm-database', 'crm-frontend', 'crm-extraction', 'crm-ingestion', 'crm-scoring', 'crm-case-summary'];

/** A stand-in for the AWS CLI, git and docker. Records commands that change things. */
function fakeWorld({
  stacks = [...REQUIRED, ...SERVICE_STACKS, COMPUTE_STACK], cluster = 'available', repositories = RETAINED_REPOSITORIES,
  logGroups = RETAINED_LOG_GROUPS, loadTestLogin = 'false', dirty = '', branch = 'main', enabledRules = [],
} = {}) {
  const changes = [];
  const present = new Set(stacks);
  const run = (command, args, { readOnly = false } = {}) => {
    const line = `${command} ${args.join(' ')}`;
    if (command === 'git') {
      if (args[0] === 'status') return dirty;
      if (args[0] === 'branch') return branch;
      return SHA;
    }
    if (!readOnly) { changes.push(line); return ''; }
    if (args[0] === 'sts') return '123456789012';
    if (args[1] === 'describe-stacks') {
      const name = args[args.indexOf('--stack-name') + 1];
      if (args.join(' ').includes('EnableLoadTestLogin')) return loadTestLogin;
      if (!present.has(name)) throw new CommandError(`Stack with id ${name} does not exist`);
      return 'CREATE_COMPLETE';
    }
    if (args[1] === 'list-exports') {
      const name = args.join(' ').match(/Name=='([^']+)'/)[1];
      return name.includes('RepositoryUri') ? `123.dkr.ecr.example/${name}` : `value-of-${name}`;
    }
    if (args[0] === 'rds') return cluster;
    if (args[0] === 'events') return JSON.stringify(enabledRules);
    if (args[0] === 'ecr' && args[1] === 'describe-repositories') return JSON.stringify(repositories);
    if (args[0] === 'ecr' && args[1] === 'get-login-password') return 'secret-token';
    if (args[0] === 'logs') {
      const prefix = args[args.indexOf('--log-group-name-prefix') + 1];
      return JSON.stringify(logGroups.filter((name) => name.startsWith(prefix)));
    }
    throw new Error(`Unexpected read: ${line}`);
  };
  return { run, changes };
}

function environment(world, overrides = {}) {
  const lines = [];
  const env = createEnvironment({
    run: world.run,
    log: (line) => lines.push(line),
    confirm: async () => true,
    fetchFn: async (url) => (url.includes('truststore')
      ? { ok: true, status: 200, text: async () => 'pem' }
      : { status: 401 }),
    sleep: async () => {},
    writeFile: () => {},
    ...overrides,
  });
  return { env, lines };
}

const indexOf = (changes, text) => changes.findIndex((line) => line.includes(text));

test('down deletes services, then compute, then what they keep, and stops Aurora last', async () => {
  const world = fakeWorld();
  assert.equal(await environment(world).env.down(), true);
  const { changes } = world;

  for (const name of SERVICE_STACKS) assert.ok(changes.some((line) => line.includes(`delete-stack --stack-name ${name} `)), name);
  const lastServiceWait = Math.max(...SERVICE_STACKS.map((name) => indexOf(changes, `stack-delete-complete --stack-name ${name}`)));
  const compute = indexOf(changes, `delete-stack --stack-name ${COMPUTE_STACK} `);
  const repository = indexOf(changes, 'ecr delete-repository');
  const stop = indexOf(changes, 'stop-db-cluster');
  assert.ok(lastServiceWait < compute, 'services are fully gone before compute');
  assert.ok(indexOf(changes, `stack-delete-complete --stack-name ${COMPUTE_STACK}`) < repository, 'compute is fully gone before its repositories');
  assert.equal(stop, changes.length - 1, 'Aurora stops last');
  assert.equal(changes.filter((line) => line.includes('delete-repository')).length, 6);
  assert.equal(changes.filter((line) => line.includes('delete-log-group')).length, 7);
});

test('down can only touch its own allowlist, and can never delete the database or other stacks', async () => {
  const world = fakeWorld();
  await environment(world).env.down();
  const allowed = new Set([...SERVICE_STACKS, COMPUTE_STACK]);
  for (const line of world.changes) {
    assert.doesNotMatch(line, /delete-db|crm-database|delete-bucket|s3 rb|crm-network|crm-security|crm-frontend|crm-scoring |crm-cicd/, line);
    if (line.includes('delete-stack')) assert.ok(allowed.has(line.match(/--stack-name (\S+)/)[1]), line);
  }
});

test('down does nothing when the person does not confirm', async () => {
  const world = fakeWorld();
  assert.equal(await environment(world, { confirm: async () => false }).env.down(), false);
  assert.deepEqual(world.changes, []);
});

test('a dry run asks for no confirmation', async () => {
  let asked = false;
  const world = fakeWorld();
  await environment(world, { dryRun: true, confirm: async () => { asked = true; return false; } }).env.down();
  assert.equal(asked, false);
});

test('down can be re-run after finishing, and changes nothing the second time', async () => {
  const world = fakeWorld({ stacks: REQUIRED, repositories: [], logGroups: [], cluster: 'stopped' });
  await environment(world).env.down();
  assert.deepEqual(world.changes, []);
});

test('down leaves a similarly named log group alone', async () => {
  const world = fakeWorld({ logGroups: [...RETAINED_LOG_GROUPS, '/ecs/user-service-old'] });
  await environment(world).env.down();
  assert.ok(!world.changes.some((line) => line.includes('/ecs/user-service-old')));
});

test('down stops rather than stopping Aurora in a state it cannot be stopped in', async () => {
  const world = fakeWorld({ cluster: 'backing-up' });
  await assert.rejects(environment(world).env.down(), /backing-up/);
  assert.ok(!world.changes.some((line) => line.includes('stop-db-cluster')));
});

test('down turns scripted login off only if it is on, and warns about enabled schedules', async () => {
  const on = fakeWorld({ loadTestLogin: 'true', enabledRules: ['crm-scoring-schedule'] });
  const { env, lines } = environment(on);
  await env.down();
  assert.ok(on.changes.some((line) => line.includes('EnableLoadTestLogin=false')));
  assert.ok(lines.some((line) => line.includes('crm-scoring-schedule')));

  const off = fakeWorld();
  await environment(off).env.down();
  assert.ok(!off.changes.some((line) => line.includes('EnableLoadTestLogin')));
});

test('up starts Aurora first, then compute, then user-service, then the others', async () => {
  const world = fakeWorld({ stacks: REQUIRED, cluster: 'stopped' });
  assert.equal(await environment(world).env.up(), true);
  const { changes } = world;
  const start = indexOf(changes, 'start-db-cluster');
  const ready = indexOf(changes, 'db-cluster-available');
  const compute = indexOf(changes, `--stack-name ${COMPUTE_STACK}`);
  const user = indexOf(changes, 'user-service-deploy.py deploy');
  const client = indexOf(changes, '--stack-name crm-client-service');
  assert.deepEqual([start, ready, compute, user, client], [start, ready, compute, user, client].sort((a, b) => a - b));
  assert.equal(start, 0);
  for (const name of ['client', 'transaction', 'scoring', 'interaction', 'documents']) {
    assert.ok(changes.some((line) => line.includes(`docker build`) && line.includes(`${name}-service/Dockerfile`) && line.includes(SHA)), name);
    assert.ok(changes.some((line) => line.includes(`--stack-name crm-${name}-service`) && line.includes(`ImageTag=${SHA}`)), name);
  }
  assert.ok(changes[changes.length - 1].includes('services-stable'));
});

test('up does not start Aurora if it is already running', async () => {
  const world = fakeWorld({ stacks: REQUIRED });
  await environment(world).env.up();
  assert.ok(!world.changes.some((line) => line.includes('start-db-cluster')));
});

test('up refuses uncommitted changes and missing stacks, before changing anything', async () => {
  const dirty = fakeWorld({ stacks: REQUIRED, dirty: ' M README.md', cluster: 'stopped' });
  await assert.rejects(environment(dirty).env.up(), /Commit or stash/);
  assert.deepEqual(dirty.changes, []);

  const missing = fakeWorld({ stacks: REQUIRED.filter((name) => name !== 'crm-scoring'), cluster: 'stopped' });
  await assert.rejects(environment(missing).env.up(), /crm-scoring/);
  assert.deepEqual(missing.changes, []);
});

test('up only exempts a test IP when asked, and checks its format', async () => {
  const plain = fakeWorld({ stacks: REQUIRED });
  await environment(plain).env.up();
  assert.ok(!plain.changes.some((line) => line.includes('TestClientCidr')));

  const exempt = fakeWorld({ stacks: REQUIRED });
  await environment(exempt).env.up({ testClientCidr: '203.0.113.10/32' });
  assert.ok(exempt.changes.some((line) => line.includes('TestClientCidr=203.0.113.10/32')));

  await assert.rejects(environment(fakeWorld({ stacks: REQUIRED })).env.up({ testClientCidr: '0.0.0.0/0' }), /must look like/);
});

test('the docker login token is passed on stdin, never as an argument', async () => {
  const seen = [];
  const world = fakeWorld({ stacks: REQUIRED });
  const run = (command, args, options = {}) => { seen.push({ command, args, options }); return world.run(command, args, options); };
  await environment(world, { run }).env.up();
  const login = seen.find((call) => call.command === 'docker' && call.args[0] === 'login');
  assert.equal(login.options.input, 'secret-token');
  assert.ok(!login.args.includes('secret-token'));
});

test('parseArgs accepts the documented options and rejects anything else', () => {
  assert.deepEqual(parseArgs(['down', '--dry-run', '--yes']), { action: 'down', dryRun: true, yes: true });
  assert.equal(parseArgs(['up', '--profile', 'cs301']).profile, 'cs301');
  assert.throws(() => parseArgs(['delete']), /Use:/);
  assert.throws(() => parseArgs(['up', '--force']), /Unknown option/);
  assert.throws(() => parseArgs(['down', '--test-client-cidr', '1.2.3.4/32']), /only applies/);
});
