'use strict';
/**
 * Takes the running system down between sessions to save money, and brings it back. Safe to re-run
 * after a failure: each step checks the current state first.
 *
 *   npm run env:down                      delete the service stacks and crm-compute, then stop Aurora
 *   npm run env:up                        start Aurora, then redeploy crm-compute and the services
 *   npm run env:down -- --dry-run         show what would change, changing nothing
 *
 * Options: --dry-run, --yes (skip the confirmation), --profile <name>,
 *          --test-client-cidr <ip/32> (env:up only: exempt this IP from the WAF, for load tests)
 *
 * What stays: Aurora's data, Cognito users, the frontend, Lambda stacks, crm-cicd, the network and the
 * mock bank. Nothing here can delete the database. The NAT gateways keep billing. AWS restarts a stopped
 * Aurora cluster after 7 days, so run env:down again if a gap lasts longer.
 *
 * env:up needs Docker, Python and cfn-lint, and a clean commit, because image tags are the commit SHA.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');

const REGION = 'ap-southeast-1';
const CLUSTER = 'crm-aurora';
const COMPUTE_STACK = 'crm-compute';
const ROOT = path.resolve(__dirname, '../..');
const RDS_CA_URL = 'https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem';

// user-service deploys through its own helper, which works out its proxy settings. It goes first
// because the other services call it to check that a user is active.
const USER_SERVICE = 'user-service';
const OTHER_SERVICES = [
  { name: 'client-service', exportName: 'ClientService' },
  { name: 'transaction-service', exportName: 'TransactionService' },
  { name: 'scoring-service', exportName: 'ScoringService' },
  { name: 'interaction-service', exportName: 'InteractionService' },
  { name: 'documents-service', exportName: 'DocumentsService' },
];
const ALL_SERVICES = [USER_SERVICE, ...OTHER_SERVICES.map((service) => service.name)];
const SERVICE_STACKS = ALL_SERVICES.map((name) => `crm-${name}`);
// Everything below is kept when its stack is deleted, and has a fixed name, so it blocks the next deploy.
const RETAINED_REPOSITORIES = ALL_SERVICES;
const RETAINED_LOG_GROUPS = [
  ...ALL_SERVICES.map((name) => `/ecs/${name}`),
  '/aws/lambda/crm-user-service-auth-audit',
];
// Other stacks these depend on. env:up doesn't create them, so it stops early if one is missing.
const REQUIRED_STACKS = ['crm-iam', 'crm-network', 'crm-security', 'crm-database', 'crm-frontend',
  'crm-extraction', 'crm-ingestion', 'crm-scoring', 'crm-case-summary'];

class CommandError extends Error {}

/** Runs a command. Read-only commands always run; anything else is only printed in a dry run. */
function createRunner({ dryRun, profile, log }) {
  return function run(command, args, { readOnly = false, input, show = false } = {}) {
    if (!readOnly) log(`${dryRun ? 'Would run' : 'Running'}: ${command} ${args.join(' ')}`);
    if (dryRun && !readOnly) return '';
    const result = spawnSync(command, args, {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, AWS_REGION: REGION, AWS_DEFAULT_REGION: REGION, ...(profile && { AWS_PROFILE: profile }) },
      stdio: show ? ['pipe', 'inherit', 'inherit'] : 'pipe',
    });
    if (result.error) throw new CommandError(`Could not run ${command}: ${result.error.message}`);
    if (result.status !== 0) {
      const detail = String(result.stderr || '').trim().split('\n').pop();
      throw new CommandError(`${command} ${args.slice(0, 2).join(' ')} failed${detail ? `: ${detail}` : ''}`);
    }
    return String(result.stdout || '').trim();
  };
}

function createEnvironment({ run, log, confirm, dryRun = false, profile, fetchFn = fetch, sleep, writeFile = fs.writeFileSync }) {
  const pause = sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  const aws = (args, options) => run('aws', [...args, '--region', REGION], options);
  const read = (args) => aws(args, { readOnly: true });
  const readJson = (args) => JSON.parse(read([...args, '--output', 'json']) || 'null');

  function stackStatus(name) {
    try {
      return read(['cloudformation', 'describe-stacks', '--stack-name', name, '--query', 'Stacks[0].StackStatus', '--output', 'text']);
    } catch (error) {
      if (error instanceof CommandError && /does not exist/.test(error.message)) return null;
      throw error;
    }
  }
  const stackExport = (name) => read(['cloudformation', 'list-exports', '--query', `Exports[?Name=='${name}'].Value`, '--output', 'text']);
  const clusterStatus = () => read(['rds', 'describe-db-clusters', '--db-cluster-identifier', CLUSTER, '--query', 'DBClusters[0].Status', '--output', 'text']);
  const deployRole = () => stackExport('crm-iam-DeployRoleArn');

  function deleteStacks(names) {
    const role = deployRole();
    const present = names.filter((name) => stackStatus(name));
    for (const name of names) if (!present.includes(name)) log(`${name} is already gone.`);
    for (const name of present) aws(['cloudformation', 'delete-stack', '--stack-name', name, '--role-arn', role]);
    for (const name of present) aws(['cloudformation', 'wait', 'stack-delete-complete', '--stack-name', name]);
  }

  async function down() {
    log(`Account ${read(['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'])}, region ${REGION}.`);
    log(`This deletes ${[...SERVICE_STACKS, COMPUTE_STACK].join(', ')}, their ECR images and their CloudWatch logs, then stops ${CLUSTER}.`);
    log('Save any ZAP and JMeter reports first. Aurora data and Cognito users are kept.');
    if (!dryRun && !(await confirm('Type TEAR DOWN to continue: ', 'TEAR DOWN'))) {
      log('Cancelled. Nothing was changed.');
      return false;
    }

    log('\n1. Checking schedules');
    const rules = readJson(['events', 'list-rules', '--query', "Rules[?starts_with(Name,'crm-') && State=='ENABLED'].Name"]) || [];
    for (const rule of rules) log(`Warning: ${rule} is ENABLED. It will fail while Aurora is stopped.`);

    log('\n2. Turning off scripted load-test login, if it is on');
    const loadTestLogin = read(['cloudformation', 'describe-stacks', '--stack-name', 'crm-cognito-dev', '--query',
      "Stacks[0].Parameters[?ParameterKey=='EnableLoadTestLogin'].ParameterValue", '--output', 'text']);
    if (loadTestLogin === 'true') {
      aws(['cloudformation', 'deploy', '--template-file', 'infrastructure/cognito.yaml', '--stack-name', 'crm-cognito-dev',
        '--capabilities', 'CAPABILITY_IAM', '--parameter-overrides', 'EnableLoadTestLogin=false'], { show: true });
    }

    log('\n3. Deleting the service stacks');
    deleteStacks(SERVICE_STACKS);

    log('\n4. Deleting crm-compute');
    deleteStacks([COMPUTE_STACK]);

    log('\n5. Removing what the stacks keep, which would block the next deploy');
    const repositories = readJson(['ecr', 'describe-repositories', '--query', 'repositories[].repositoryName']) || [];
    for (const name of RETAINED_REPOSITORIES) {
      if (repositories.includes(name)) aws(['ecr', 'delete-repository', '--repository-name', name, '--force']);
    }
    for (const name of RETAINED_LOG_GROUPS) {
      const found = readJson(['logs', 'describe-log-groups', '--log-group-name-prefix', name, '--query', 'logGroups[].logGroupName']) || [];
      if (found.includes(name)) aws(['logs', 'delete-log-group', '--log-group-name', name]);
    }

    log('\n6. Stopping Aurora');
    const status = clusterStatus();
    if (status === 'available') aws(['rds', 'stop-db-cluster', '--db-cluster-identifier', CLUSTER]);
    else if (status === 'stopped' || status === 'stopping') log(`${CLUSTER} is already ${status}.`);
    else throw new CommandError(`${CLUSTER} is ${status}, so it can't be stopped yet. Wait a few minutes, then run this again.`);

    log('\nDone. Compute is gone and Aurora is stopping. AWS restarts it after 7 days, so run this again if the gap is longer.');
    return true;
  }

  function checkCleanCommit() {
    if (read2('git', ['status', '--porcelain', '--untracked-files=no'])) {
      throw new CommandError('Commit or stash your changes first: image tags are the commit SHA, so the code must be committed.');
    }
    const branch = read2('git', ['branch', '--show-current']);
    if (branch !== 'main') log(`Warning: deploying from ${branch || 'a detached commit'}, not main.`);
    return read2('git', ['rev-parse', 'HEAD']);
  }
  function read2(command, args) { return run(command, args, { readOnly: true }); }

  async function checkApi() {
    const url = `${stackExport('crm-compute-ApiUrl')}/api/users`;
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      try {
        const response = await fetchFn(url);
        if (response.status === 401) return log(`${url} answers 401 with no token, as it should.`);
        log(`Waiting for the API: it returned ${response.status}.`);
      } catch {
        log('Waiting for the API and its DNS record.');
      }
      await pause(30000);
    }
    throw new CommandError(`${url} did not answer as expected. Check the target groups and /ecs/ logs.`);
  }

  async function up({ testClientCidr } = {}) {
    if (testClientCidr && !/^\d{1,3}(\.\d{1,3}){3}\/32$/.test(testClientCidr)) {
      throw new CommandError('--test-client-cidr must look like 203.0.113.10/32.');
    }
    log('1. Checking prerequisites');
    const sha = checkCleanCommit();
    const missing = REQUIRED_STACKS.filter((name) => !stackStatus(name));
    if (missing.length) throw new CommandError(`Deploy these first (see the README): ${missing.join(', ')}.`);
    const computeStatus = stackStatus(COMPUTE_STACK);
    if (computeStatus === 'ROLLBACK_COMPLETE') throw new CommandError(`${COMPUTE_STACK} failed earlier. Run env:down, then try again.`);
    log(`Deploying commit ${sha}.`);

    log('\n2. Starting Aurora');
    const status = clusterStatus();
    if (status === 'stopped') aws(['rds', 'start-db-cluster', '--db-cluster-identifier', CLUSTER]);
    else if (status !== 'available') log(`${CLUSTER} is ${status}. Waiting for it.`);
    if (status !== 'available') aws(['rds', 'wait', 'db-cluster-available', '--db-cluster-identifier', CLUSTER]);

    const role = deployRole();
    log('\n3. Deploying crm-compute');
    aws(['cloudformation', 'deploy', '--template-file', 'infrastructure/compute.yaml', '--stack-name', COMPUTE_STACK,
      '--capabilities', 'CAPABILITY_NAMED_IAM', '--role-arn', role, '--no-fail-on-empty-changeset',
      ...(testClientCidr ? ['--parameter-overrides', `TestClientCidr=${testClientCidr}`] : [])], { show: true });

    log(`\n4. Deploying ${USER_SERVICE}`);
    run('python', ['infrastructure/services/user-service-deploy.py', 'deploy', ...(profile ? ['--profile', profile] : [])], { show: true });

    log('\n5. Building and deploying the other services');
    if (!dryRun) {
      const response = await fetchFn(RDS_CA_URL);
      if (!response.ok) throw new CommandError(`Could not download the RDS CA bundle (HTTP ${response.status}).`);
      writeFile(path.join(ROOT, 'certs', 'global-bundle.pem'), await response.text());
    }
    if (!dryRun) {
      const registry = stackExport(`crm-compute-${OTHER_SERVICES[0].exportName}RepositoryUri`).split('/')[0];
      const password = aws(['ecr', 'get-login-password'], { readOnly: true });
      run('docker', ['login', '--username', 'AWS', '--password-stdin', registry], { input: password });
    }
    for (const { name, exportName } of OTHER_SERVICES) {
      const repository = dryRun ? `<${name} repository>` : stackExport(`crm-compute-${exportName}RepositoryUri`);
      const image = `${repository}:${sha}`;
      run('docker', ['build', '--platform', 'linux/amd64', '-f', `${name}/Dockerfile`, '-t', image, '.'], { show: true });
      run('docker', ['push', image], { show: true });
      aws(['cloudformation', 'deploy', '--template-file', `infrastructure/${name}.yaml`, '--stack-name', `crm-${name}`,
        '--capabilities', 'CAPABILITY_NAMED_IAM', '--role-arn', role, '--no-fail-on-empty-changeset',
        '--parameter-overrides', `ImageTag=${sha}`], { show: true });
    }

    log('\n6. Checking it works');
    aws(['ecs', 'wait', 'services-stable', '--cluster', dryRun ? '<cluster>' : stackExport('crm-compute-ClusterName'), '--services', ...ALL_SERVICES]);
    if (!dryRun) await checkApi();
    log('\nDone. Sign in at https://app.itsag3t1.com and open a client to confirm.');
    if (testClientCidr) log(`${testClientCidr} skips the WAF. Redeploy crm-compute without it when testing ends.`);
    return true;
  }

  return { down, up };
}

function parseArgs(argv) {
  const [action, ...rest] = argv;
  if (!['down', 'up'].includes(action)) throw new CommandError('Use: environment.js down|up [--dry-run] [--yes] [--profile <name>] [--test-client-cidr <ip/32>]');
  const options = { action, dryRun: false, yes: false };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--dry-run') options.dryRun = true;
    else if (rest[i] === '--yes') options.yes = true;
    else if (rest[i] === '--profile') { options.profile = rest[i += 1]; }
    else if (rest[i] === '--test-client-cidr') { options.testClientCidr = rest[i += 1]; }
    else throw new CommandError(`Unknown option ${rest[i]}`);
  }
  if (options.testClientCidr && action !== 'up') throw new CommandError('--test-client-cidr only applies to up.');
  return options;
}

async function askToConfirm(question, expected) {
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(question)).trim() === expected;
  } finally {
    prompt.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const log = (line) => process.stdout.write(`${line}\n`);
  const environment = createEnvironment({
    run: createRunner({ dryRun: options.dryRun, profile: options.profile, log }),
    log,
    dryRun: options.dryRun,
    profile: options.profile,
    confirm: options.yes ? async () => true : askToConfirm,
  });
  if (options.dryRun) log('Dry run: nothing will be changed.\n');
  if (options.action === 'down') await environment.down();
  else await environment.up({ testClientCidr: options.testClientCidr });
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`\nStopped: ${error.message}\nIt's safe to fix this and run the same command again.\n`);
    process.exitCode = 1;
  });
}

module.exports = { createEnvironment, parseArgs, CommandError, SERVICE_STACKS, RETAINED_REPOSITORIES, RETAINED_LOG_GROUPS, COMPUTE_STACK };
