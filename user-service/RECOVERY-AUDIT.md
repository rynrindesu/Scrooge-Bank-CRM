# Confirmed recovery auditing

The existing Cognito recovery screen stays in use. Its `PostConfirmation_ConfirmForgotPassword`
trigger supplies confirmation that recovery completed, together with the immutable Cognito
subject. This is separate from ambiguous CloudTrail page/redirect observations.

`infrastructure/recovery-audit.yaml` defines the entire delivery path: a JavaScript Lambda,
an encrypted SQS queue and dead-letter queue, a restricted producer role, a consumer policy,
14-day logs and CloudWatch alarms. No VPC, NAT Gateway or database is needed by the Lambda.
The pool's hook is configured through `RecoveryAuditFunctionArn` in `infrastructure/cognito.yaml`.

## Evidence and delivery

- The hook handles only completed password recovery for the configured pool and web client.
  Sign-up and initial invitation password replacement are not counted as recovery.
- It emits only source invocation ID, user ID, pool/client ID, event name and UTC confirmation
  time. It never copies client metadata, email, username, passwords, codes or tokens.
- The source time is when Cognito invokes the completion hook, not the later import time.
- The worker writes `PASSWORD_RESET`, `Success`, `CognitoPostConfirmation`, actor/target user
  ID and source time into the real SQL audit trail. There is no actor lookup by email.
- Deduplication, audit insertion and credential cutoff update are one database transaction.
  The message is acknowledged only after commit. Unknown users and DB failures retry; after
  five receives the message goes to the DLQ. Queue retention is 14 days: investigate outages
  before retention expires.
- Late evidence advances only the event-time `credentials_valid_after` cutoff. Old refresh
  sessions cannot bypass it because access checks use signed `auth_time`. A later login is
  preserved; there is no delayed global-sign-out job. Enforcement starts when the worker
  imports the event, not synchronously in Cognito.
- Deduplication covers redelivery of one Lambda invocation's message. Separate Cognito trigger
  invocations have separate evidence IDs and may generate separate audit rows. Direct reset
  API use also retains its synchronous local success record; its trigger record is additional
  confirmation, not another user action. CloudTrail observations remain separate.

## Deployment

1. Install dependencies and run the user-service migration CLI with migration-only credentials
   (`npm run migrate --workspace user-service` from the repository root).
2. Deploy `infrastructure/recovery-audit.yaml` through CloudFormation with the **existing** pool
   and web client IDs. Set `ConsumerRoleName` to the ECS task role, or `ConsumerUserName` to the
   local development IAM user. Both can be provided. The consumer can receive/delete messages
   and read queue attributes, but cannot publish or purge messages.
3. Set the existing Cognito stack's `RecoveryAuditFunctionArn` parameter to output
   `RecoveryConfirmationFunctionArn`. Review the change set and preserve other existing pool
   settings, especially any invitation-template change that has not been approved/deployed.
4. Set `RECOVERY_AUDIT_QUEUE_URL` in the runtime environment to output `RecoveryAuditQueueUrl`.
   Restart user-service with `WORKER_ENABLED=true`. There is a startup warning if unconfigured.
5. Perform a real forgotten-password recovery on a test account and confirm the attributed
   `PASSWORD_RESET` success record in Audit Trail. Do not invoke the production Lambda with
   invented reset events; that would fabricate audit evidence.

The Lambda's invocation permission is restricted to this pool/account. IAM administrators
who can alter roles, invoke Lambda directly or change code remain a trusted boundary.

## Failure handling

The DLQ and Lambda error alarms are visible in CloudWatch. They have no notification target;
connect the team's monitoring destination before unattended production operation. Review them
alongside worker warnings. An unavailable worker leaves confirmed evidence queued. Database
failures must not be “fixed” by deleting queue messages.

The Lambda writes the same minimal confirmation record to its private log group before
publishing. If publishing fails it throws a sanitized error; this is not proof that Cognito
rolled back the changed password. Investigate the alarm and retain that backup evidence.
If a valid message reaches the DLQ, fix its cause and use an authorized operator's SQS redrive
after a reviewed CloudFormation queue-policy update authorizes that operator (the default
producer-only policy deliberately rejects other senders, including redrive operators);
the source ID makes redelivery safe. A failed-publish backup needs a reviewed import from the
trusted log source, not a guessed event from a user report. No automatic log replay is installed.

## Verification

`tests/recovery-audit.test.js` executes the **actual inline Lambda code** from the template and
checks scope, data minimization, failure reporting, duplicate delivery, rollback and old/new
session handling. `tests/recovery-audit.integration.js` verifies real local PostgreSQL
rollback/retry, deduplication, source-time audit rows and grants; all fixtures roll back and
AWS is stubbed. These tests do not substitute for a live recovery or code expiry/reuse check.

AWS reference: [Post-confirmation trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-post-confirmation.html).

## Current development setup and deployment handoff

On 10 October 2026, migration 003 was applied to local PostgreSQL. All 122 unit/HTTP tests,
the rollback-only recovery SQL integration test, type checking and frontend build passed.
AWS validated both templates. Deployment was attempted as `CRM-Darren`, but AWS denied
`iam:CreatePolicy` for `ConsumerPolicy`; CloudFormation rolled back. No Cognito trigger was
attached and no queue URL was installed in the local runtime. The IAM simulation read was
also denied. **This is implemented locally but not yet active in AWS.**
Rollback completed and the empty failed stack record was removed, so the same stack name
can be deployed by the infrastructure owner. The existing Cognito stack was untouched.

An infrastructure owner can deploy with their existing authorized profile; the commands
below are run from the repository root. Replace `OWNER_PROFILE` with that profile name.
Do not grant broad IAM administration to the application user just to deploy this stack.

```sh
aws cloudformation deploy \
  --template-file infrastructure/recovery-audit.yaml \
  --stack-name crm-recovery-audit-dev \
  --parameter-overrides UserPoolId=ap-southeast-1_XPWHR6q7d WebClientId=4qndkbu8shob3nrt4vuf7pvq35 ConsumerUserName=CRM-Darren \
  --capabilities CAPABILITY_IAM --profile OWNER_PROFILE --region ap-southeast-1

aws cloudformation describe-stacks --stack-name crm-recovery-audit-dev \
  --query 'Stacks[0].Outputs' --profile OWNER_PROFILE --region ap-southeast-1

node user-service/scripts/prepare-recovery-hook.js OWNER_PROFILE ap-southeast-1 crm-cognito-dev
```

Copy the `RecoveryConfirmationFunctionArn` output into `FUNCTION_ARN` below. The generated
template preserves the currently deployed invitation settings; the improved invitation in
the canonical `cognito.yaml` remains a separate pending change.

```sh
aws cloudformation deploy \
  --template-file infrastructure/packaged-recovery-cognito.yaml \
  --stack-name crm-cognito-dev \
  --parameter-overrides RecoveryAuditFunctionArn=FUNCTION_ARN \
  --capabilities CAPABILITY_IAM --no-execute-changeset \
  --profile OWNER_PROFILE --region ap-southeast-1
```

Review the resulting change set: only `UserPool` should change, with no replacement. Execute
it using CloudFormation after review. Existing parameter values are preserved by `deploy`.
Add output `RecoveryAuditQueueUrl` as `RECOVERY_AUDIT_QUEUE_URL` in ignored `user-service/.env`
(or the ECS task environment) and restart the service. Keep `WORKER_ENABLED=true`. Then use
the [live recovery checklist](PROFILE-RECOVERY-ACCEPTANCE.md). No real recovery was performed
during implementation, and the production trigger was never invoked with synthetic events.
