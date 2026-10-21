# Deploy user-service

`user-service.yaml` creates the log group, bounded task role, task definition,
ECS service, encrypted identity/audit/maintenance queues and dead-letter queues,
a filtering Lambda, an active regional CloudTrail trail with private S3 logs,
and one shared daily EventBridge maintenance rule. It
imports the existing compute, database and security resources.
Bridge networking uses port 3000 in the container and a dynamic host port. Two tasks
run on distinct hosts with 512 MiB limits and 384 MiB reservations. The cluster's
default capacity provider is inherited. The shared host security group already
allows the ALB dynamic ports and database access; do not add task networking or a
second database ingress rule.

For the event queues, shared daily maintenance, coordinated wake-up timeouts and
deployment/verification order, see [Aurora auto-pause](../../user-service/AURORA-AUTO-PAUSE.md).

## Live prerequisites checked on 17 October 2026 (Singapore)

- `crm-compute`, `crm-iam`, `crm-database` and `crm-security` exist in account
  `351854075744`, region `ap-southeast-1`.
- There are two connected x86_64 ECS hosts. Build `linux/amd64`, including on an
  Apple Silicon Mac. The helper discovers architecture instead of assuming the
  builder's architecture.
- Cognito exports already exist in `crm-security`; no new pool or exports are
  needed. The latest deployment check confirms the production callback/logout
  URLs are now allowed by the existing frontend client.
- The ALB routes `/api/users*` and `/api/auth/*` to user-service. Public audit
  routing is deferred until the team standardises the path at the next meeting.
  A missing `/api/user-audit` rule does not block this deployment; Audit Trail
  remains unavailable through the public API until routing is agreed and deployed.
- Aurora contains all eight expected users tables. Migration history confirms
  `001_users.sql`, `002_runtime_protection.sql` and `003_recovery_audit.sql` are applied.
  A read through the runtime secret authenticated as `users_svc` and found one active
  Root Admin. No setup, migrations or bootstrap were rerun. See
  `infrastructure/sql/README.md` for the separate migration role.
- No recovery-audit stack is currently deployed. Confirmed hosted-reset auditing
  remains optional in the service template and incomplete until that pipeline is
  enabled. The CloudTrail importer remains enabled with its required permission.
- `/tests/auth-suite` is not present in this checkout. Obtain the team's actual
  suite and its required tokens/fixtures; local unit tests are not its substitute.

The commands below assume the repo root. They use the existing `cs301` profile;
substitute an authorized profile as needed. No credentials belong in the template.

The currently deployed frontend uses `https://d2maxu7xpfga6k.cloudfront.net` while
the custom app domain is being prepared. Use that same origin for the service's
`FrontendOrigin` and Cognito's `AdditionalFrontendOrigin`. Cognito retains the
localhost and planned `app.itsag3t1.com` URLs as well. The callback must match
exactly, including `/auth/callback`; otherwise Cognito returns `redirect_mismatch`.

## Shared changes before deployment

1. Deploy using the existing `/api/auth/*` and `/api/users*` rules in `crm-compute`.
   Do not add an audit listener path as part of this release. The team will
   standardise audit routing separately; the existing application code is retained.
2. Update the existing Cognito stack using the added `ProductionFrontendOrigin`
   parameter. It preserves the current callback/logout URLs and adds production
   ones. Set `SignInUrl` to the production origin for invitation links. Review the
   change set because the canonical Cognito template also contains the previously
   prepared invitation/recovery changes. Preserve the pool, client and existing
   parameters; no replacement should occur.

   ```sh
   aws cloudformation deploy \
     --template-file infrastructure/cognito.yaml \
     --stack-name crm-cognito-dev --profile cs301 --region ap-southeast-1 \
     --capabilities CAPABILITY_IAM --no-execute-changeset \
     --parameter-overrides \
       ProductionFrontendOrigin=https://app.itsag3t1.com \
       SignInUrl=https://app.itsag3t1.com/ \
       CreateTaskPolicy=false
   ```

   Review and execute the resulting CloudFormation change set. The user-service
   task role now owns its Cognito permissions; no optional Cognito managed policy
   is required. If production URLs already equal the original callback/logout
   parameters, use the existing parameters directly and leave this extra origin
   empty to avoid duplicate URLs.

3. Confirm Aurora migrations `001_users.sql`, `002_runtime_protection.sql` and
   `003_recovery_audit.sql` are applied, the runtime secret authenticates as
   `users_svc`, and the intended Root Admin exists in both Aurora and Cognito.
   Never put migration/admin credentials in the API task. The API intentionally
   checks its users table before listening.
4. For confirmed hosted-reset auditing, deploy `recovery-audit.yaml` through
   `crm-cfn-deploy`, with the existing pool/client IDs, then attach its function as
   the existing Cognito pool's post-confirmation hook. Its role now has the shared
   boundary and its queue ARN/URL are exported. Pass that stack name to the helper
   with `--recovery-stack crm-recovery-audit-dev`. Leave `ConsumerRoleName` empty:
   this service creates its own queue-scoped inline consumer policy, avoiding a
   dependency cycle. Keep any existing local consumer configuration if needed.
   See `user-service/RECOVERY-AUDIT.md` for the hook and live evidence checks.

## Check, build and deploy

Install Python 3.12+, AWS CLI, Docker with buildx, Node 22 and `cfn-lint`. The helper
uses only the Python standard library. A temporary linter installation is enough:

```sh
python3 -m venv /tmp/crm-cfn-lint
/tmp/crm-cfn-lint/bin/pip install cfn-lint
export CFN_LINT=/tmp/crm-cfn-lint/bin/cfn-lint
```

Inspect dependencies without changing AWS resources:

```sh
python3 infrastructure/services/user-service-deploy.py check --profile cs301 \
  --frontend-origin https://d2maxu7xpfga6k.cloudfront.net
```

The check reports missing users/auth routes and production redirects, and discovers the actual
ALB subnet CIDRs used by `TRUST_PROXY_CIDRS`. Runtime proxy trust is restricted to
those subnets; direct clients cannot select their own rate-limit IP through a
forged forwarding header. The host SG must continue to restrict dynamic-port
ingress to the ALB SG.

After the checks pass, review and commit the implementation. The deploy command
requires a clean working tree so the immutable image tag identifies its source:

```sh
python3 infrastructure/services/user-service-deploy.py deploy --profile cs301 \
  --frontend-origin https://d2maxu7xpfga6k.cloudfront.net
# Add --recovery-stack crm-recovery-audit-dev when that pipeline is enabled.
```

The helper lints the template, runs the user-service/shared tests, archives the
committed source into a temporary build context, downloads the public RDS CA bundle
over HTTPS, builds for the ECS hosts, logs in to ECR using temporary Docker config,
and pushes `<imported repository URI>:<full Git SHA>`. It never builds a deployment
image from uncommitted source or uses `latest`. A retry reuses an already-pushed
SHA instead of trying to overwrite its immutable tag.

It deploys `crm-user-service` through the imported `crm-iam-DeployRoleArn`, passing
`ImageTag`, `CpuArchitecture`, `TrustedProxyCidrs`, `FrontendOrigin` and the optional
`RecoveryAuditStackName`. The new `MaintenanceSchedule` defaults to
`cron(0 19 * * ? *)` (03:00 Singapore daily). Pass `--maintenance-schedule` to
change it; omitting the option preserves the current parameter on updates.
Deploy the template and image together and verify all three queue URLs:
`IDENTITY_JOB_QUEUE_URL`, `AUTH_AUDIT_QUEUE_URL` and `MAINTENANCE_QUEUE_URL` must
match this stack's outputs. Review the active trail, private 90-day S3 archive,
sanitizing Lambda, rules, queues and alarms along with IAM changes. These
resources are already deployed; the review update adds the identity DLQ alarm
and preserves their identities. There is no database migration for
this release. All other production settings and application permissions
are declared in the template. No local `.env` is loaded into the container.

No `crm-compute` deploy is required. Its local template returns to a 60-second
ALB timeout, but the live ALB is still 120 seconds. Reapplying compute can refresh
the SSM AMI and replace ECS hosts. After the changed shared-library consumers and
frontend are rebuilt and accepted, use a separately reviewed ALB-only attribute
update; record the temporary stack drift. See the [safe ALB procedure](../../user-service/AURORA-AUTO-PAUSE.md#separate-alb-only-procedure-future-approval-required).
The user-service helper does not roll out other services or the frontend.

For manual builds, the existing Dockerfile must be built from the repository root,
and `certs/global-bundle.pem` must exist. The Docker build now fails immediately if
that public bundle is missing. The file remains ignored in Git; automated builds
download it, rather than depending on a developer's untracked file.

## Acceptance

```sh
python3 infrastructure/services/user-service-deploy.py verify --profile cs301
```

This waits for service stability and checks exactly two RUNNING tasks on different
container instances, healthy target registrations for those **current task ports**,
anonymous `GET /api/users` returning `401 UNAUTHENTICATED`, and recent JSON logs in
both current task streams under `/ecs/user-service`. It also checks the active
trail, both API/hosted-login event types, the shared schedule and the current task
queue configuration. It does not prove live Cognito event delivery; use the
[Aurora acceptance checks](../../user-service/AURORA-AUTO-PAUSE.md). The container health endpoint
is `/health`; it need not be routed publicly by the ALB.

Finally run the team's `/tests/auth-suite` against the imported `crm-compute-ApiUrl`.
Also exercise browser login/callback/logout and real password recovery when the
recovery pipeline is enabled. Audit Trail verification is deferred until the team
standardises and deploys its public routing. The verification helper explicitly does not
claim those interactive or token-dependent acceptance checks have passed.

For failures, inspect CloudFormation events, ECS stopped-task reasons, target health
and `/ecs/user-service`. Common causes are missing TLS settings, a missing public
CA bundle, missing database tables/grants, a mismatched CPU architecture, and
missing Cognito/CloudTrail permissions. The service deployment circuit breaker
rolls back failed updates. Logs are retained when deleting the stack; an intentional
recreation must account for the retained `/ecs/user-service` log group.
