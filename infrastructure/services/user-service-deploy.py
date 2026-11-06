#!/usr/bin/env python3
"""Check dependencies, deploy a committed image, or verify ECS acceptance.

Uses Python 3.12+, AWS CLI, Docker buildx, Node/npm and cfn-lint. Never reads
secret values or modifies the shared compute, database or Cognito stacks.
"""
import argparse
import fnmatch
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / 'infrastructure/services/user-service.yaml'
CA_URL = 'https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def command(args, **kwargs):
    # On Windows, npm is npm.cmd, which subprocess can't find from the bare name.
    args = [shutil.which(args[0]) or args[0], *args[1:]]
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


class Deployment:
    def __init__(self, options):
        self.options = options
        self.cli = ['aws', '--region', options.region, '--no-cli-pager']
        if options.profile:
            self.cli += ['--profile', options.profile]
        self.exports = {e['Name']: e['Value'] for e in self.aws('cloudformation', 'list-exports')['Exports']}

    def aws(self, *args):
        output = command(self.cli + list(args) + ['--output', 'json'], capture_output=True, text=True).stdout
        return json.loads(output) if output.strip() else {}

    def export(self, name):
        require(name in self.exports, f'Missing CloudFormation export: {name}')
        return self.exports[name]

    def check(self):
        for name in ['crm-iam-BoundaryArn', 'crm-iam-DeployRoleArn',
                     'crm-compute-TaskExecutionRoleArn', 'crm-compute-UserServiceRepositoryUri',
                     'crm-database-ClusterEndpoint', 'crm-database-UsersDbSecretArn',
                     'crm-database-KmsKeyArn', 'crm-security-UserPoolArn',
                     'crm-security-CognitoDomain', 'crm-security-ServiceClientId']:
            self.export(name)
        cluster_name = self.export('crm-compute-ClusterName')
        cluster = self.aws('ecs', 'describe-clusters', '--clusters', cluster_name)['clusters'][0]
        provider = self.export('crm-compute-CapacityProviderName')
        require(any(p['capacityProvider'] == provider and p.get('weight', 0) > 0
                    for p in cluster['defaultCapacityProviderStrategy']), 'Shared cluster default capacity provider is missing.')
        ids = self.aws('ecs', 'list-container-instances', '--cluster', cluster_name)['containerInstanceArns']
        require(len(ids) >= 2, 'Two ECS hosts are required for distinctInstance placement.')
        hosts = self.aws('ecs', 'describe-container-instances', '--cluster', cluster_name,
                         '--container-instances', *ids)['containerInstances']
        active = [h for h in hosts if h['status'] == 'ACTIVE' and h['agentConnected']]
        require(len(active) >= 2, 'Two connected ACTIVE ECS hosts are required.')
        architectures = {next(a['value'] for a in h['attributes'] if a['name'] == 'ecs.cpu-architecture') for h in active}
        require(len(architectures) == 1, 'Shared hosts have mixed architectures; select a compatible placement strategy first.')
        architecture = architectures.pop()
        require(architecture in ('x86_64', 'arm64'), f'Unsupported architecture: {architecture}')
        self.cpu, self.platform = ('X86_64', 'linux/amd64') if architecture == 'x86_64' else ('ARM64', 'linux/arm64')
        alb = self.aws('elbv2', 'describe-load-balancers', '--load-balancer-arns',
                       self.export('crm-compute-AlbArn'))['LoadBalancers'][0]
        subnet_ids = [a['SubnetId'] for a in alb['AvailabilityZones']]
        subnets = self.aws('ec2', 'describe-subnets', '--subnet-ids', *subnet_ids)['Subnets']
        self.proxy_cidrs = ','.join(sorted(s['CidrBlock'] for s in subnets))
        problems = []
        attributes = self.aws('elbv2', 'describe-load-balancer-attributes',
                              '--load-balancer-arn', self.export('crm-compute-AlbArn'))['Attributes']
        attributes = {a['Key']: a['Value'] for a in attributes}
        if attributes.get('routing.http.xff_header_processing.mode') != 'append':
            problems.append('The ALB must append the actual client address to X-Forwarded-For.')
        rules = self.aws('elbv2', 'describe-rules', '--listener-arn',
                         self.export('crm-compute-HttpsListenerArn'))['Rules']
        target = self.export('crm-compute-UserServiceTargetGroupArn')
        group = self.aws('elbv2', 'describe-target-groups', '--target-group-arns', target)['TargetGroups'][0]
        if group['TargetType'] != 'instance' or group.get('HealthCheckPath') != '/health':
            problems.append('The shared target group must use instance targets and health path /health.')
        patterns = [p for r in rules
                    if any(a.get('TargetGroupArn') == target for a in r['Actions'])
                    for c in r['Conditions'] if c['Field'] == 'path-pattern'
                    for p in c.get('Values', [])]
        # The standardized audit path uses the existing users listener rule.
        for path in ['/api/users', '/api/users/me', '/api/users/audit-logs', '/api/auth/login']:
            if not any(fnmatch.fnmatchcase(path, p) for p in patterns):
                problems.append(f'crm-compute must route {path} to the existing user-service target group.')
        client = self.aws('cognito-idp', 'describe-user-pool-client',
                          '--user-pool-id', self.export('crm-security-UserPoolId'),
                          '--client-id', self.export('crm-security-FrontendClientId'))['UserPoolClient']
        origin = self.options.frontend_origin
        if origin + '/auth/callback' not in client.get('CallbackURLs', []):
            problems.append(f'Cognito must allow callback {origin}/auth/callback.')
        if origin + '/' not in client.get('LogoutURLs', []):
            problems.append(f'Cognito must allow logout {origin}/.')
        if self.options.recovery_stack:
            self.export(self.options.recovery_stack + '-QueueUrl')
            self.export(self.options.recovery_stack + '-QueueArn')
        else:
            print('NOTICE: confirmed hosted-reset auditing is not configured; see user-service/RECOVERY-AUDIT.md.')
        print(f'ECS hosts: {len(active)} connected; image platform: {self.platform}; trusted ALB subnets: {self.proxy_cidrs}')
        print('Database prerequisite: migrations 001–003 and Root Admin must exist; this check does not access database secrets.')
        require(not problems, '\n'.join(problems))
        print('Shared deployment configuration checks passed.')

    def deploy(self):
        self.check()
        require(not command(['git', 'status', '--porcelain'], capture_output=True, text=True).stdout.strip(),
                'Commit the reviewed changes first. Deployment requires a clean working tree and a real commit SHA.')
        sha = command(['git', 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
        command([os.environ.get('CFN_LINT', 'cfn-lint'), str(TEMPLATE)])
        command(['npm', 'test', '--workspace', 'user-service', '--workspace', '@crm/shared'])
        repository = self.export('crm-compute-UserServiceRepositoryUri')
        registry, name = repository.split('/', 1)
        image = f'{repository}:{sha}'
        # A retry reuses an immutable image; authorization/network failures are not
        # mistaken for an absent image and must stop the deployment.
        result = self.aws('ecr', 'batch-get-image', '--repository-name', name,
                          '--image-ids', f'imageTag={sha}')
        failures = result.get('failures', [])
        require(all(f['failureCode'] == 'ImageNotFound' for f in failures), f'ECR image lookup failed: {failures}')
        if not result.get('images'):
            # Build only committed files. Ignored env files, logs and local fixtures
            # never enter the image; the sole extra file is the public RDS CA bundle.
            with tempfile.TemporaryDirectory(prefix='crm-user-image-') as folder:
                folder = Path(folder)
                archive = folder / 'source.tar'
                context = folder / 'source'
                context.mkdir()
                command(['git', 'archive', '--format=tar', '--output', str(archive), sha])
                with tarfile.open(archive) as source:
                    source.extractall(context, filter='data')
                with urllib.request.urlopen(CA_URL, timeout=30) as response:
                    ca = response.read()
                require(b'-----BEGIN CERTIFICATE-----' in ca, 'RDS CA download did not contain certificates.')
                (context / 'certs/global-bundle.pem').write_bytes(ca)
                command(['docker', 'buildx', 'build', '--platform', self.platform, '--load',
                         '-f', str(context / 'user-service/Dockerfile'), '-t', image, str(context)])
            # Keep temporary ECR credentials out of the user's Docker configuration.
            with tempfile.TemporaryDirectory(prefix='crm-ecr-login-') as docker_config:
                password = command(self.cli + ['ecr', 'get-login-password'], capture_output=True, text=True).stdout
                command(['docker', '--config', docker_config, 'login', '--username', 'AWS',
                         '--password-stdin', registry], input=password, text=True)
                command(['docker', '--config', docker_config, 'push', image])
        else:
            print(f'Reusing existing immutable image {image}')
        schedule = ([f'MaintenanceSchedule={self.options.maintenance_schedule}']
                    if self.options.maintenance_schedule else [])
        mfa_exemptions = ([f'MfaExemptSubjects={self.options.mfa_exempt_subjects}']
                          if self.options.mfa_exempt_subjects is not None else [])
        command(self.cli + ['cloudformation', 'deploy', '--template-file', str(TEMPLATE),
                           '--stack-name', 'crm-user-service', '--capabilities', 'CAPABILITY_NAMED_IAM',
                           '--role-arn', self.export('crm-iam-DeployRoleArn'), '--no-fail-on-empty-changeset',
                           '--parameter-overrides', f'ImageTag={sha}', f'CpuArchitecture={self.cpu}',
                           f'FrontendOrigin={self.options.frontend_origin}', f'TrustedProxyCidrs={self.proxy_cidrs}',
                           f'RecoveryAuditStackName={self.options.recovery_stack}'] + schedule + mfa_exemptions)
        self.verify()

    def verify(self):
        cluster = self.export('crm-compute-ClusterName')
        outputs = self.aws('cloudformation', 'describe-stacks', '--stack-name', 'crm-user-service')['Stacks'][0]['Outputs']
        outputs = {o['OutputKey']: o['OutputValue'] for o in outputs}
        trail = self.aws('cloudtrail', 'get-trail-status', '--name', outputs['AuthenticationTrailArn'])
        require(trail.get('IsLogging'), 'Authentication CloudTrail trail must be actively logging.')
        event_rule = self.aws('events', 'describe-rule', '--name', outputs['AuthenticationEventsRuleName'])
        pattern = json.loads(event_rule['EventPattern'])
        require(event_rule['State'] == 'ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS' and
                {'AWS API Call via CloudTrail', 'AWS Service Event via CloudTrail'} <= set(pattern['detail-type']),
                'Cognito rule must include API and hosted-login events, including read-only management events.')
        daily = self.aws('events', 'describe-rule', '--name', outputs['DailyMaintenanceRuleName'])
        require(daily['State'] == 'ENABLED' and daily['ScheduleExpression'] == outputs['MaintenanceSchedule'],
                'Shared daily maintenance schedule is missing or disabled.')
        definition = self.aws('ecs', 'describe-task-definition', '--task-definition', outputs['TaskDefinitionArn'])['taskDefinition']
        container = next(c for c in definition['containerDefinitions'] if c['name'] == 'user-service')
        environment = {e['name']: e['value'] for e in container['environment']}
        require(environment.get('IDENTITY_JOB_QUEUE_URL') == outputs['IdentityJobQueueUrl'] and
                environment.get('AUTH_AUDIT_QUEUE_URL') == outputs['AuthAuditQueueUrl'] and
                environment.get('MAINTENANCE_QUEUE_URL') == outputs['MaintenanceQueueUrl'],
                'Current user-service task definition must use the stack identity, audit and maintenance queues.')
        service = outputs['ServiceName']
        command(self.cli + ['ecs', 'wait', 'services-stable', '--cluster', cluster, '--services', service])
        ids = self.aws('ecs', 'list-tasks', '--cluster', cluster, '--service-name', service)['taskArns']
        # Auto scaling may run more than the minimum of two tasks.
        require(len(ids) >= 2, f'Expected at least two service tasks, found {len(ids)}.')
        tasks = self.aws('ecs', 'describe-tasks', '--cluster', cluster, '--tasks', *ids)['tasks']
        require(all(t['lastStatus'] == 'RUNNING' for t in tasks), 'Not all tasks are RUNNING.')
        require(all(t['taskDefinitionArn'] == outputs['TaskDefinitionArn'] for t in tasks),
                'Tasks must run the task definition exported by the current stack.')
        hosts = {t['containerInstanceArn'] for t in tasks}
        require(len(hosts) == len(tasks), 'Tasks must run on distinct hosts.')
        target_group = self.export('crm-compute-UserServiceTargetGroupArn')
        instances = self.aws('ecs', 'describe-container-instances', '--cluster', cluster,
                             '--container-instances', *sorted(hosts))['containerInstances']
        ec2 = {i['containerInstanceArn']: i['ec2InstanceId'] for i in instances}
        expected = {(ec2[t['containerInstanceArn']], b['hostPort']) for t in tasks
                    for c in t['containers'] if c['name'] == 'user-service'
                    for b in c['networkBindings'] if b['containerPort'] == 3000}
        targets = self.aws('elbv2', 'describe-target-health', '--target-group-arn', target_group)['TargetHealthDescriptions']
        healthy = {(t['Target']['Id'], t['Target']['Port']) for t in targets if t['TargetHealth']['State'] == 'healthy'}
        require(len(expected) == len(tasks) and expected <= healthy, 'All current task targets must be healthy.')
        url = self.export('crm-compute-ApiUrl') + '/api/users'
        try:
            response = urllib.request.urlopen(url, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = json.load(response)
            require(response.status == 401 and body.get('error', {}).get('code') == 'UNAUTHENTICATED',
                    'Anonymous GET /api/users must return 401 UNAUTHENTICATED.')
        # Check each current task stream, not stale logs from an older deployment.
        for task in tasks:
            stream = 'ecs/user-service/' + task['taskArn'].rsplit('/', 1)[1]
            events = self.aws('logs', 'get-log-events', '--log-group-name', '/ecs/user-service',
                              '--log-stream-name', stream, '--start-time', str(int((time.time()-3600)*1000)))['events']
            entries = []
            for event in events:
                try:
                    entries.append(json.loads(event['message']))
                except json.JSONDecodeError:
                    pass
            require(any(isinstance(e, dict) and e.get('service') == 'user-service' for e in entries),
                    f'No recent JSON application logs in {stream}.')
        print(f'PASS: {len(tasks)} running tasks on different hosts, all current targets healthy, anonymous users request is 401, JSON logs from every task.')
        print('PASS: active CloudTrail trail, API/hosted-login event rule, shared maintenance schedule and current queue configuration.')
        print('Still required: live Cognito event delivery, duplicate/retry and daily catch-up acceptance; see user-service/AURORA-AUTO-PAUSE.md.')
        print('Still required: run the team /tests/auth-suite against ' + self.export('crm-compute-ApiUrl') + '. This script does not replace it.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['check', 'deploy', 'verify'])
    parser.add_argument('--profile', default=os.environ.get('AWS_PROFILE'))
    parser.add_argument('--region', default='ap-southeast-1')
    parser.add_argument('--frontend-origin', default='https://app.itsag3t1.com')
    parser.add_argument('--recovery-stack', default='')
    parser.add_argument('--maintenance-schedule', default=None,
                        help='Optional EventBridge UTC cron expression. New stacks default to 03:00 Singapore daily; omission preserves the existing value.')
    parser.add_argument('--mfa-exempt-subjects',
                        help='Comma-separated Cognito subs. Omit to preserve the stack value or pass an empty string to clear it.')
    options = parser.parse_args()
    require(options.frontend_origin.startswith('https://') and not options.frontend_origin.endswith('/'),
            'Frontend origin must be HTTPS without a trailing slash.')
    getattr(Deployment(options), options.action)()


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(error.stderr or str(error), file=sys.stderr)
        sys.exit(1)
    except (RuntimeError, urllib.error.URLError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
