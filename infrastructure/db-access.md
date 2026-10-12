# Temporary private Aurora access

## Verified setup — 13 October 2026 (Singapore)

- `crm-db-access`: `CREATE_COMPLETE` in `ap-southeast-1`, account `351854075744`.
- Instance: `i-0eaa7a0e4e4d229a1`, Systems Manager `Online`.
- Profile `cs301` successfully started a remote-host forwarding session.
- Local listener: `127.0.0.1:15432`; `pg_isready` returned `accepting connections`.
- Only network readiness was tested. No SQL setup, migrations, credential reads,
  or Cognito account changes were performed during this step.
- A tunnel was left running in this Codex session. Reopen it with the commands
  below if it disconnects; do not open a second listener on the same local port.

`db-access.yaml` creates a small private EC2 instance managed by Systems Manager,
using the existing CRM VPC/NAT and the `crm-cfn-deploy` CloudFormation role. It has
no public IP, no inbound security-group rules, and no database credentials. Its
role only has the standard Systems Manager instance permissions, bounded by
`crm-boundary`. Its network access permits HTTPS outbound and PostgreSQL to the
database security group. The stack owns the corresponding database ingress rule.

Deploy from the repository root:

```sh
aws cloudformation deploy \
  --template-file infrastructure/db-access.yaml \
  --stack-name crm-db-access \
  --role-arn arn:aws:iam::351854075744:role/crm-cfn-deploy \
  --capabilities CAPABILITY_NAMED_IAM \
  --profile cs301 --region ap-southeast-1
```

## Open the tunnel

The operator needs `ssm:StartSession` permissions and the AWS Session Manager
plugin. No AWS keys or database passwords belong in this document or template.
Official plugin installation instructions:
https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-macos-overview.html

During this setup, the official Apple-silicon plugin was extracted into
`/private/tmp/crm-db-access-client/sessionmanager-bundle/bin`. That temporary
directory may disappear after cleanup/reboot; use the official installer for a
lasting installation. To use that temporary copy in your current terminal:

```sh
export PATH="/private/tmp/crm-db-access-client/sessionmanager-bundle/bin:$PATH"
```

Fetch the current instance ID (it changes if the stack is recreated):

```sh
ACCESS_INSTANCE_ID=$(aws cloudformation describe-stacks \
  --stack-name crm-db-access --profile cs301 --region ap-southeast-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`InstanceId`].OutputValue | [0]' \
  --output text)

aws ssm start-session \
  --target "$ACCESS_INSTANCE_ID" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters '{"host":["crm-aurora.cluster-crcwuko4kdlb.ap-southeast-1.rds.amazonaws.com"],"portNumber":["5432"],"localPortNumber":["15432"]}' \
  --profile cs301 --region ap-southeast-1
```

Leave that terminal running. In a second terminal, check connectivity:

```sh
pg_isready -h 127.0.0.1 -p 15432 -d postgres -U crm_admin -t 10
```

An accepting-connections result establishes PostgreSQL reachability; it does not
verify the database password, SQL privileges, or completion of migrations.
The deployed database stack exports `DbName=postgres`, not `crm`.

For authenticated `psql` work in the next step, retain the Aurora hostname for
TLS verification while connecting to the tunnel using `hostaddr=127.0.0.1`,
`port=15432`, `sslmode=verify-full` and the official RDS CA bundle. Do not disable
certificate verification. Node clients also need to preserve the Aurora TLS
hostname; simply replacing DB_HOST with localhost is not sufficient for verified
TLS. Configure that separately before running migrations.

## Close and remove access

Ctrl+C closes the local tunnel. It does not stop the EC2 instance or its charges.
The t3.micro instance and 8 GiB EBS volume incur charges while provisioned
(instance compute charges stop when the instance is stopped; the volume remains).
The stack uses the existing NAT gateway and creates no additional NAT gateway.

When the team no longer needs this access, delete only the access stack:

```sh
aws cloudformation delete-stack --stack-name crm-db-access \
  --profile cs301 --region ap-southeast-1
aws cloudformation wait stack-delete-complete --stack-name crm-db-access \
  --profile cs301 --region ap-southeast-1
```

This removes the access machine, its volume, role/profile and network rule. It
does not delete the Aurora cluster or its data. Existing database/network stacks
cannot be deleted while this stack imports their exports; remove access first.

AWS remote-host forwarding reference:
https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html#sessions-remote-port-forwarding
