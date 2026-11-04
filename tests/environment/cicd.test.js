'use strict';
// Checks what .github/workflows/deploy.yml deploys, and that its roles only trust this repo's main branch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '../..');
const {
  COMPONENTS, selectByFiles, selectByName, toOutputs, changedFiles,
} = require('../../infrastructure/cicd/select-components');

const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const names = (components) => components.map((component) => component.name).sort();
const deployed = (...files) => names(selectByFiles(files));

const SERVICES = ['user', 'client', 'transaction', 'scoring', 'interaction', 'documents'].map((name) => `${name}-service`);
const LAMBDAS = ['case-summary-lambda', 'extraction-lambda', 'ingestion-lambda', 'scoring-lambda'];

test('a service change deploys only that service', () => {
  for (const service of SERVICES) {
    assert.deepEqual(deployed(`${service}/src/index.js`), [service]);
    assert.deepEqual(deployed(`${service}/Dockerfile`), [service]);
  }
});

test('a Lambda change deploys only that Lambda, not the service holding it', () => {
  assert.deepEqual(deployed('scoring-service/lambdas/scoring/src/index.js'), ['scoring-lambda']);
  assert.deepEqual(deployed('interaction-service/lambdas/case-summary/src/summary.js'), ['case-summary-lambda']);
  assert.deepEqual(deployed('transaction-service/lambdas/ingestion/src/index.js'), ['ingestion-lambda']);
  assert.deepEqual(deployed('documents-service/lambdas/extraction/src/index.js'), ['extraction-lambda']);
});

test('a merge touching a service and its Lambda deploys both', () => {
  assert.deepEqual(
    deployed('scoring-service/src/app.js', 'scoring-service/lambdas/scoring/src/index.js'),
    ['scoring-lambda', 'scoring-service'],
  );
});

test('a template change deploys only its own component', () => {
  assert.deepEqual(deployed('infrastructure/services/user-service.yaml'), ['user-service']);
  assert.deepEqual(deployed('infrastructure/scoring-service.yaml'), ['scoring-service']);
  assert.deepEqual(deployed('infrastructure/scoring.yaml'), ['scoring-lambda']);
  assert.deepEqual(deployed('infrastructure/case-summary.yaml'), ['case-summary-lambda']);
  assert.deepEqual(deployed('infrastructure/ingestion.yaml'), ['ingestion-lambda']);
  assert.deepEqual(deployed('infrastructure/extraction.yaml'), ['extraction-lambda']);
});

test('shared code deploys every service and Lambda, and the lock file also deploys the frontend', () => {
  assert.deepEqual(deployed('shared/db/index.js'), [...SERVICES, ...LAMBDAS].sort());
  assert.deepEqual(deployed('package-lock.json'), [...SERVICES, ...LAMBDAS, 'frontend'].sort());
});

test('the test accounts file deploys the two Lambdas that bundle it', () => {
  assert.deepEqual(deployed('mock-core-banking/fixtures/accounts.json'), ['ingestion-lambda', 'scoring-lambda']);
});

test('files that change nothing deployed deploy nothing', () => {
  for (const file of ['README.md', 'scoring-service/README.md', 'shared/README.md', 'docs/spec.md', 'tests/load/README.md',
    'infrastructure/compute.yaml', 'infrastructure/cicd.yaml', 'infrastructure/github-oidc.yaml',
    '.github/workflows/deploy.yml', 'infrastructure/cicd/select-components.js', 'package-lock.json.bak']) {
    assert.deepEqual(deployed(file), [], file);
  }
});

test('unknown changed files deploy everything', () => {
  assert.equal(selectByFiles(null).length, COMPONENTS.length);
  assert.equal(changedFiles('0000000000000000000000000000000000000000', 'HEAD'), null);
  assert.equal(changedFiles('', 'HEAD'), null);
  assert.equal(changedFiles('not-a-real-commit', 'HEAD'), null);
});

test('a manual run deploys the named component, or everything', () => {
  assert.deepEqual(names(selectByName('frontend')), ['frontend']);
  assert.equal(selectByName('all').length, COMPONENTS.length);
  assert.throws(() => selectByName('nope'), /Unknown component/);
});

test('every component can be chosen in a manual run', () => {
  const workflow = read('.github/workflows/deploy.yml');
  for (const { name } of COMPONENTS) {
    assert.match(workflow, new RegExp(`\\n          - ${name}\\n`), name);
  }
});

test('outputs match what the workflow reads', () => {
  const outputs = toOutputs(selectByName('all'));
  assert.equal(JSON.parse(outputs.services).length, 6);
  assert.equal(JSON.parse(outputs.lambdas).length, 4);
  assert.equal(outputs.frontend, 'true');
  assert.deepEqual(toOutputs([]), { services: '[]', lambdas: '[]', frontend: 'false' });
});

test('every template and Dockerfile a component names exists', () => {
  for (const { matrix, name } of COMPONENTS) {
    if (matrix.templateFile) assert.ok(fs.existsSync(path.join(root, matrix.templateFile)), matrix.templateFile);
    if (matrix.exportName) assert.ok(fs.existsSync(path.join(root, name, 'Dockerfile')), name);
  }
});

test('every Lambda workspace has a build:release script', () => {
  const output = execFileSync('npm', ['query', '.workspace', '--workspaces=false'], { cwd: root, encoding: 'utf8', shell: true });
  const workspaces = JSON.parse(output);
  for (const { matrix, kind } of COMPONENTS) {
    if (kind !== 'lambdas') continue;
    const workspace = workspaces.find((candidate) => candidate.name === matrix.workspace);
    assert.ok(workspace, matrix.workspace);
    assert.ok(workspace.scripts['build:release'], matrix.workspace);
  }
});

test('all three roles trust only the main branch of this repository, with the IDs GitHub really sends', () => {
  const template = read('infrastructure/cicd.yaml');
  assert.match(template, /Default: 'repo:cs301-itsa@50582581\/project-2026-27T1-g3-t1@1405009177:ref:refs\/heads\/main'/);
  assert.equal(template.match(/:sub': !Ref GitHubSubject/g).length, 3);
  assert.equal(template.match(/:aud': sts\.amazonaws\.com/g).length, 3);
  assert.equal(template.match(/StringLike/g), null);
  assert.equal(template.match(/PermissionsBoundary: !ImportValue crm-iam-BoundaryArn/g).length, 3);
});

test('nothing still depends on a connection, webhook, token or pipeline', () => {
  const template = read('infrastructure/cicd.yaml');
  assert.doesNotMatch(template, /AWS::CodePipeline|AWS::CodeBuild|AWS::CodeStarConnections|AWS::SecretsManager/);
});

test('the workflow stores no credentials', () => {
  const workflow = read('.github/workflows/deploy.yml');
  assert.doesNotMatch(workflow, /secrets\.|aws-access-key-id|aws-secret-access-key/);
});

test('only a push to main can deploy', () => {
  const workflow = read('.github/workflows/deploy.yml');
  assert.match(workflow, /on:\n  push:\n    branches: \[main\]\n/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(workflow, /staging/);
});

test('CI runs for main and staging', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.equal(workflow.match(/branches: \[main, staging\]/g).length, 2);
});

test('the required source check has the name the branch rules use, and rejects other branches', () => {
  const workflow = read('.github/workflows/pr-source.yml');
  assert.match(workflow, /name: Source is staging\n/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /"\$HEAD_REF" != "staging"/);
  // A fork's branch can also be called staging.
  assert.match(workflow, /"\$HEAD_REPO" != "\$THIS_REPO"/);
});
