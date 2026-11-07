'use strict';
// Checks that the ALB reaches every service over HTTPS, and that containers and
// target groups take the protocol from one place (crm-compute-TargetProtocol).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const compute = read('infrastructure/compute.yaml');
const SERVICES = ['User', 'Client', 'Transaction', 'Scoring', 'Interaction', 'Documents'];
const block = (name) => {
  const start = compute.indexOf(`  ${name}:\n`);
  assert.notEqual(start, -1, name);
  const end = compute.indexOf('\n\n', start);
  return compute.slice(start, end === -1 ? undefined : end);
};

test('TargetProtocol is HTTP or HTTPS, and a new crm-compute gets HTTPS', () => {
  const parameter = block('TargetProtocol');
  assert.match(parameter, /\n {4}Default: HTTPS\n/);
  assert.match(parameter, /\n {4}AllowedValues: \[HTTP, HTTPS\]\n/);
});

test('every target group and its health check use TargetProtocol', () => {
  for (const service of SERVICES) {
    const group = block(`${service}ServiceTargetGroup`);
    assert.match(group, /\n {6}Protocol: !Ref TargetProtocol\n/, service);
    assert.match(group, /\n {6}HealthCheckProtocol: !Ref TargetProtocol\n/, service);
  }
});

test('crm-compute exports TargetProtocol for the service stacks', () => {
  assert.match(compute, /\n  TargetProtocol:\n.*\n    Value: !Ref TargetProtocol\n    Export: \{ Name: !Sub '\$\{AWS::StackName\}-TargetProtocol' \}/);
});

test('every service stack passes the exported protocol to its container as LISTEN_PROTOCOL', () => {
  for (const service of SERVICES) {
    const file = service === 'User' ? 'infrastructure/services/user-service.yaml' : `infrastructure/${service.toLowerCase()}-service.yaml`;
    assert.match(read(file), /- \{ ?Name: LISTEN_PROTOCOL, Value: !ImportValue crm-compute-TargetProtocol ?\}/, file);
  }
});

test('every service listens through createServer, which serves LISTEN_PROTOCOL', () => {
  for (const service of SERVICES) {
    const server = read(`${service.toLowerCase()}-service/src/server.js`);
    assert.match(server, /createServer\((app|createApp\(\))\)\.listen\(/, service);
    assert.doesNotMatch(server, /(^|[^.\w])(app|createApp\(\))\.listen\(/, service);
  }
});
