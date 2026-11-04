'use strict';
/**
 * Decides what .github/workflows/deploy.yml deploys, and prints it as GitHub Actions outputs.
 *
 * A push deploys each component whose files changed. A manual run deploys the component it names, or
 * all of them. If the changed files can't be worked out, for example after a force push, everything
 * deploys, because deploying too much is safer than silently missing a change.
 */
const { execFileSync } = require('node:child_process');

const SHARED = ['shared/', 'package-lock.json'];

function service(name, exportName, templateFile) {
  return {
    kind: 'services',
    name,
    paths: [`${name}/`, ...SHARED, templateFile],
    ignore: [`${name}/lambdas/`],
    matrix: { name, exportName, stackName: `crm-${name}`, templateFile },
  };
}

function lambda(name, workspace, stackName, folder, extraPaths = []) {
  const templateFile = `infrastructure/${stackName.replace('crm-', '')}.yaml`;
  return {
    kind: 'lambdas',
    name,
    paths: [folder, ...extraPaths, ...SHARED, templateFile],
    ignore: [],
    matrix: { name, workspace, stackName, templateFile },
  };
}

const ACCOUNTS_FIXTURE = 'mock-core-banking/fixtures/accounts.json';

const COMPONENTS = [
  service('user-service', 'UserService', 'infrastructure/services/user-service.yaml'),
  service('client-service', 'ClientService', 'infrastructure/client-service.yaml'),
  service('transaction-service', 'TransactionService', 'infrastructure/transaction-service.yaml'),
  service('scoring-service', 'ScoringService', 'infrastructure/scoring-service.yaml'),
  service('interaction-service', 'InteractionService', 'infrastructure/interaction-service.yaml'),
  service('documents-service', 'DocumentsService', 'infrastructure/documents-service.yaml'),
  lambda('scoring-lambda', 'crm-scoring', 'crm-scoring', 'scoring-service/lambdas/scoring/', [ACCOUNTS_FIXTURE]),
  lambda('case-summary-lambda', '@crm/case-summary', 'crm-case-summary', 'interaction-service/lambdas/case-summary/'),
  lambda('ingestion-lambda', '@crm/ingestion', 'crm-ingestion', 'transaction-service/lambdas/ingestion/', [ACCOUNTS_FIXTURE]),
  lambda('extraction-lambda', 'crm-extraction', 'crm-extraction', 'documents-service/lambdas/extraction/'),
  { kind: 'frontend', name: 'frontend', paths: ['frontend/', 'package-lock.json'], ignore: [], matrix: { name: 'frontend' } },
];

const under = (file, path) => (path.endsWith('/') ? file.startsWith(path) : file === path);

function isAffected(component, file) {
  if (file.endsWith('.md')) return false;
  if (component.ignore.some((path) => under(file, path))) return false;
  return component.paths.some((path) => under(file, path));
}

/** files: the changed paths, or null when they aren't known. */
function selectByFiles(files) {
  if (files === null) return COMPONENTS;
  return COMPONENTS.filter((component) => files.some((file) => isAffected(component, file)));
}

function selectByName(name) {
  if (name === 'all') return COMPONENTS;
  const selected = COMPONENTS.filter((component) => component.name === name);
  if (selected.length === 0) throw new Error(`Unknown component: ${name}`);
  return selected;
}

function toOutputs(components) {
  const of = (kind) => components.filter((component) => component.kind === kind).map((component) => component.matrix);
  return {
    services: JSON.stringify(of('services')),
    lambdas: JSON.stringify(of('lambdas')),
    frontend: String(of('frontend').length > 0),
  };
}

function changedFiles(before, after) {
  if (!before || /^0+$/.test(before)) return null;
  try {
    const output = execFileSync('git', ['diff', '--name-only', before, after], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return output.split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

function main(env) {
  const selected = env.COMPONENT
    ? selectByName(env.COMPONENT)
    : selectByFiles(changedFiles(env.BEFORE, env.AFTER));
  for (const [key, value] of Object.entries(toOutputs(selected))) {
    process.stdout.write(`${key}=${value}\n`);
  }
}

if (require.main === module) main(process.env);

module.exports = { COMPONENTS, selectByFiles, selectByName, toOutputs, changedFiles };
