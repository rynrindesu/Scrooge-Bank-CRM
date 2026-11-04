'use strict';
// Checks which files start which CodeBuild project, using the patterns in infrastructure/cicd.yaml.
// The patterns run on RE2 in AWS. They use nothing that behaves differently in JavaScript.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, '../../infrastructure/cicd.yaml'), 'utf8').replace(/\r\n/g, '\n');

const projects = new Map();
for (const block of template.split(/\n(?=  \w+Project:\n)/).slice(1)) {
  const name = /\n      Name: (\S+)/.exec(block)[1];
  projects.set(name, new RegExp(/Type: FILE_PATH, Pattern: '([^']+)'/.exec(block)[1]));
}

const startedBy = (file) => [...projects].filter(([, pattern]) => pattern.test(file)).map(([name]) => name).sort();
const SERVICES = ['user', 'client', 'transaction', 'scoring', 'interaction', 'documents'].map((name) => `crm-${name}-service`);
const LAMBDAS = ['crm-case-summary-lambda', 'crm-extraction-lambda', 'crm-ingestion-lambda', 'crm-scoring-lambda'];

test('there is one project per service and Lambda, and one for the frontend', () => {
  assert.deepEqual([...projects.keys()].sort(), [...SERVICES, ...LAMBDAS, 'crm-frontend-build'].sort());
});

test('a service change starts only that service', () => {
  for (const name of ['user', 'client', 'transaction', 'scoring', 'interaction', 'documents']) {
    assert.deepEqual(startedBy(`${name}-service/src/index.js`), [`crm-${name}-service`]);
    assert.deepEqual(startedBy(`${name}-service/Dockerfile`), [`crm-${name}-service`]);
    assert.deepEqual(startedBy(`${name}-service/package.json`), [`crm-${name}-service`]);
  }
});

test('a Lambda change starts only that Lambda, not the service holding it', () => {
  assert.deepEqual(startedBy('scoring-service/lambdas/scoring/src/index.js'), ['crm-scoring-lambda']);
  assert.deepEqual(startedBy('interaction-service/lambdas/case-summary/src/summary.js'), ['crm-case-summary-lambda']);
  assert.deepEqual(startedBy('transaction-service/lambdas/ingestion/src/index.js'), ['crm-ingestion-lambda']);
  assert.deepEqual(startedBy('documents-service/lambdas/extraction/src/index.js'), ['crm-extraction-lambda']);
});

test('a template change starts only its own component', () => {
  assert.deepEqual(startedBy('infrastructure/services/user-service.yaml'), ['crm-user-service']);
  assert.deepEqual(startedBy('infrastructure/scoring-service.yaml'), ['crm-scoring-service']);
  assert.deepEqual(startedBy('infrastructure/scoring.yaml'), ['crm-scoring-lambda']);
  assert.deepEqual(startedBy('infrastructure/case-summary.yaml'), ['crm-case-summary-lambda']);
});

test('shared code starts every service and Lambda, and the lock file also starts the frontend', () => {
  assert.deepEqual(startedBy('shared/db/index.js'), [...SERVICES, ...LAMBDAS].sort());
  assert.deepEqual(startedBy('package-lock.json'), [...SERVICES, ...LAMBDAS, 'crm-frontend-build'].sort());
});

test('the buildspecs start the components that use them', () => {
  assert.deepEqual(startedBy('infrastructure/cicd/buildspec-service.yml'), [...SERVICES].sort());
  assert.deepEqual(startedBy('infrastructure/cicd/buildspec-lambda.yml'), [...LAMBDAS].sort());
  assert.deepEqual(startedBy('frontend/buildspec.yml'), ['crm-frontend-build']);
  assert.deepEqual(startedBy('infrastructure/cicd/wait-for-older-builds.sh').length, projects.size);
});

test('the test accounts file starts the two Lambdas that bundle it', () => {
  assert.deepEqual(startedBy('mock-core-banking/fixtures/accounts.json'), ['crm-ingestion-lambda', 'crm-scoring-lambda']);
});

test('files that change nothing deployed start nothing', () => {
  for (const file of ['README.md', 'docs/spec.md', 'tests/load/README.md', 'infrastructure/compute.yaml',
    'infrastructure/cicd.yaml', 'scoring-service/README.md', 'documents-service/migrations/003.sql',
    'package-lock.json.bak', 'scoring-service/Dockerfile.old']) {
    assert.deepEqual(startedBy(file), [], file);
  }
});

test('patterns avoid what RE2 rejects', () => {
  for (const [name, pattern] of projects) {
    assert.doesNotMatch(pattern.source, /\(\?[=!<]|\\[1-9]/, name);
  }
});

test('the token is never in the template, only a placeholder', () => {
  assert.match(template, /"Token":"not-set"/);
  assert.doesNotMatch(template, /gh[pousr]_[A-Za-z0-9]|github_pat_/);
});

test('every project waits for the token and reads it from the secret', () => {
  const blocks = template.split(/\n(?=  \w+Project:\n)/).slice(1);
  assert.equal(blocks.length, projects.size);
  for (const block of blocks) {
    assert.match(block, /Condition: HasGitHubToken/);
    assert.match(block, /Type: SECRETS_MANAGER\n\s+Resource: !Ref GitHubTokenSecret/);
  }
});

test('nothing still depends on a pipeline or connection', () => {
  assert.doesNotMatch(template, /AWS::CodePipeline|AWS::CodeStarConnections|PipelineRole|CODEPIPELINE/);
});
