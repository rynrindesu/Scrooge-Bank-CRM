# Aurora idle work and resume timeouts

The API stays running while Aurora is paused. `/health` never queries the DB.
The shared PostgreSQL pool has no minimum size and closes unused connections
after 30 seconds. Aurora can then count its configured 900 connection-free
seconds before pausing. Every service and diagnostic client must release its
connections; an empty browser page alone is not proof of database inactivity.

## Background work

- Identity operations commit `identity_job` before sending its ID to SQS.
  The worker polls SQS every five seconds, without touching PostgreSQL when the
  queue is empty. Creation still attempts synchronous completion; the queue
  handles retries, disables and global sign-out. Database locks and Complete
  state make duplicate delivery safe. Messages contain a job ID, never account
  profiles, passwords or tokens. Failed/locked jobs are not acknowledged.
- A failed send retains the known job ID in memory for prompt local processing,
  with 30-second backoff and **at most three local attempts**, counting null,
  locked, Pending and thrown outcomes. Completion removes it immediately;
  exhaustion drops only the in-memory entry, leaving the durable DB job for
  startup/daily reconciliation. Repeated notifications do not reset a retained
  entry's attempt count or backoff. SQS redelivers unacknowledged messages
  after its 180-second visibility timeout. A crash between DB commit and SQS send is recovered by startup and
  daily reconciliation of the durable DB jobs. This rare case can take up to
  24 hours; local access is blocked immediately by disabled status, revocation
  cutoffs and pending synchronization checks. Queue delivery alone is not an
  atomic outbox guarantee. If sub-minute recovery across that crash window is
  required, use a separate durable outbox relay/event pipeline.
- Authentication events follow Cognito → active CloudTrail trail → EventBridge
  → filtering/sanitizing Lambda → encrypted authentication SQS queue → user-service.
  The rule accepts both API calls and hosted-login service events, including
  read-only management events. The Lambda checks account, region, operation and
  pool/client/domain scope before publishing a projection of documented fields.
  Passwords, tokens, codes, arbitrary request bodies and raw error messages never
  enter the application audit queue. The consumer normalizes again and shares
  transactional source-event deduplication and event-time credential cutoffs with
  the history importer. Live events do not advance the historical cursor, so
  out-of-order delivery cannot skip history.
- One shared EventBridge rule queues daily maintenance at **19:00 UTC / 03:00
  Singapore**, configurable through `MaintenanceSchedule`. Production tasks have
  no hourly or daily process timers. Each worker startup requests maintenance too;
  a failed startup publish retries on subsequent queue checks without SQL polling.
  Initial maintenance deliveries use their original SQS send time as a fixed
  reconciliation cutoff. Continuations retain that cutoff and the last selected
  job ID. Duplicate maintenance deliveries use job row locks, the cutoff recheck
  and importer advisory locks/cursor/deduplication.
- Maintenance reconciles up to 1,000 pending identity jobs per delivery, removes
  expired rate-limit rows and imports up to six ten-minute cursor windows. Larger
  job or audit backlogs publish continuations before acknowledging the current
  message and keep going until caught up, even after more than a day offline.
  Identity reconciliation scans eligible jobs in job-ID order, advancing past
  successes, failures and locked rows. It never restarts the scan within a run;
  failed jobs remain durable for a later scheduled/startup run, and new jobs
  after the cutoff use their normal queue or the next recovery run. This prevents
  slow failures from becoming eligible every 30 seconds and sustaining an endless
  maintenance chain. The eligibility check is repeated under the job row lock.
  This replaces the old four-hour import cap. Catch-up is bounded per delivery,
  not per day. A visibility heartbeat protects long maintenance passes; a failed
  step, lease refresh or continuation send leaves the message for retry. Exhausted
  retries move to the appropriate DLQ and raise a CloudWatch alarm.
- Rate-limit expiry is still checked on every authentication request; daily
  garbage collection does not weaken the ten-minute limits.
- Confirmed recovery auditing remains independent and queue-driven. A missing
  optional recovery stack still means hosted-reset confirmations are not wired;
  this change does not deploy or enable that pipeline.
- With queue URLs empty in local development, known identity IDs run promptly and
  maintenance falls back to startup/daily. Production refuses to start without
  the maintenance queue, or without the authentication queue when auditing is on.
  Local continuation ticks preserve the same cutoff and bookmark until finished.

Maintenance message rollout: new workers accept existing version-1 scheduled,
startup and audit-catchup messages. New identity continuations additionally carry
`reconciliation: {before, after}`. Older workers reject that field and retain the
message; during a rolling deployment this can delay it by the 900-second
visibility timeout. A prolonged rollback can send such messages to the maintenance
DLQ. Finish the compatible rollout and inspect/redrive retained continuations;
do not discard them or remove their bookmark to make old workers accept them.
No schema migration or queue infrastructure change is required for this fix.

New app traffic, relevant delivered events, retries, deployments and daily
maintenance can wake Aurora. Empty SQS polls do not. Once connections close,
Aurora can pause after its configured idle interval. A quiet system can now sleep
between daily runs instead of being woken hourly by each task. Other services,
database clients and monitoring queries can still prevent pause.

## Trail and delivery limits

An active logging trail is required for the CloudTrail-to-EventBridge route;
CloudTrail Event History alone does not enable it. The service stack creates a
single-region trail with read/write management events and an encrypted, private
S3 log bucket. AWS trails cannot select only Cognito management events, so this
trail also records other regional management operations, excluding KMS and RDS
Data API. EventBridge and the Lambda narrow application deliveries to relevant
Cognito observations. S3 logs expire after 90 days; the bucket is retained on
stack deletion. Review existing account/organization trails before deployment to
avoid unnecessary duplicate logging and account for S3/event/Lambda costs.

The regional trail records account management activity beyond this service.
The team must decide whether user-service or shared account/platform infrastructure
owns it, its cost and its incident response. A read-only inventory on 21 October
2026 found one visible trail (including shadow trails),
`crm-user-service-auth-audit`, actively logging in `ap-southeast-1`. This scoped
snapshot is not a global billing/organization audit or a team ownership decision.
Keep the deployed trail until a reviewed ownership transition preserves delivery;
do not delete it to resolve a code-review comment.

`AuditLogBucket` already exists with a CloudFormation-generated name,
`crm-user-service-auditlogbucket-occn8usjs29d`. Retain this naming exception:
adding a conventional explicit `BucketName` requires replacement. The bucket's
encryption, private access, 90-day lifecycle and retention policies stay in place.

AWS delivery is delayed and best effort. Daily history catch-up recovers missed
queue deliveries that remain in regional Event History. It keeps the existing
five-minute buffer, twenty-minute overlap and 90-day history limit. Very late
records outside the overlap or outages beyond history retention require explicit
operator investigation/replay; the S3 archive is not automatically replayed.
The existing manual `audit:replay` command still accepts windows of at most 24h
and never advances the normal cursor.

The audit and maintenance consumer DLQs contain projected events/job envelopes.
The separate **event-delivery DLQ** can contain original EventBridge events or
Lambda failure envelopes; treat it as restricted CloudTrail evidence. Runtime
user-service has no access to that failure queue or the S3 archive. Never copy raw
failure payloads into application logs or publish them directly to the audit
queue: retry through the sanitizing function. Alarms have no notification topic
by default; connect the team's existing notification channel if required.

### Forwarder exception

Retain the inline `AuthAuditForwarder` in this stack and direct EventBridge
invocation as a documented exception to the reviewer's stated rule 6 (usual
`user-service/lambdas/` layout and separate Lambda stack/invocation convention).
This small, DB-free infrastructure adapter projects approved scalar fields before
queueing, strips passwords/tokens/codes/raw error bodies, and checks the event's
account, region and Cognito scope. Queue encryption alone does not provide that
data minimization. Direct EventBridge-to-SQS would put raw CloudTrail payloads in
the application queue and consumer DLQ. Moving a live function to another stack
also needs an explicit resource-import/ownership plan; removing it is not a
harmless refactor. Neither change is part of this review fix.

The duplicated allowlist/scope checks are intentional at the producer privacy
boundary and the worker trust boundary. The worker must still validate messages
and match subject-only candidates to local users. The actual inline-code tests
compare the template allowlist to `AUTH_EVENTS`, compare normalized API/hosted-login
fixtures before and after sanitization, and reject foreign scope and secret-bearing
fields. Update both boundaries and fixtures together if supported event shapes
change; these tests reduce drift but do not prove equivalence for every payload.
Raw events can still reach the separate restricted EventBridge/Lambda delivery DLQ;
keep that restriction and redrive through the sanitizer.

No nonempty applicable `AGENTS.md` was available in this checkout or its ancestors
during this review (`AGENTS.md` is ignored by Git). The exact rule text could not
be inspected. The exception rationale follows the review's description and its
explicit allowance for a justified exception; a maintainer should confirm it
against the team's current rule before merge.

### Poll volume

Keep the five-second short-poll tick as the accepted small-cost tradeoff in this
review. Four configured queues × two tasks × 30 days × 86,400 / 5 is approximately
**4.15 million ReceiveMessage calls/month** before work duration and outages.
With recovery unconfigured, three active queues yield approximately 3.11 million.
These are request estimates, not a bill: sends, deletes and visibility extensions
add requests, and any free allowance is shared across the account. The reviewer's
rough $1/month estimate is not a verified current regional price. Do not replace
the architecture solely to avoid these empty polls; they do not open DB connections.

## Coordinated timeouts

| Layer | Timeout |
| --- | --- |
| PostgreSQL connection attempt | 20 seconds |
| Connection acquisition, including retries and delays | 40 seconds overall |
| Other services checking status with user-service | 50 seconds overall, at most one connection-error retry |
| Frontend API requests using the session helpers, including uploads | 55 seconds |
| Shared ALB idle connection | 60 seconds in template; live value still 120 until separately changed |

Database retries cover only connection acquisition. SQL, transaction callbacks
and full authentication actions are not replayed. Exhausted transient acquisition
(including a full connection pool/server) returns `503 DEPENDENCY_UNAVAILABLE`;
non-transient errors such as invalid DB credentials retain their existing handling.
If a driver returns a client after the
acquisition deadline, it is destroyed rather than leaked or used. The login UI
keeps its busy state and explains that connecting can take a moment.
The read-only cross-service status lookup can retry one recognized transport
connection failure after 200 ms. Token acquisition, delays, fetch and body reads
share its 50-second budget. It does not refresh/replay HTTP 401 or retry other
HTTP errors, generic timeouts or application writes. Other HTTP-client callers
retain their default retry behavior unless they opt into these new options.
These limits allow wake-up; they are not end-to-end execution deadlines for all
SQL or external Cognito operations. Extended dependency outages can still fail.

## Deployment and verification

1. **No `crm-compute` deployment is required for these fixes.** The template
   returns to 60 seconds, but that does not change the already-deployed 120-second
   value. Do not reapply the shared compute stack just for this attribute: its
   SSM AMI lookup can refresh the launch template and replace ECS hosts. See the
   separate ALB-only procedure below.
2. Deploy the updated user-service stack/image together through
   `infrastructure/services/user-service-deploy.py`. In addition to the existing
   identity queue it creates the trail/log bucket, filtering Lambda, event rule,
   audit and maintenance queues/DLQs, alarms and daily rule. The new image requires
   `MAINTENANCE_QUEUE_URL` and `AUTH_AUDIT_QUEUE_URL`; an image-only rollout is
   insufficient. Preserve `RecoveryAuditStackName`. No DB migration is required.
   Verification must match **all three** queue URLs (`IDENTITY_JOB_QUEUE_URL`,
   `AUTH_AUDIT_QUEUE_URL`, `MAINTENANCE_QUEUE_URL`) to this stack's outputs. The
   identity DLQ alarm is added by this update; the trail, bucket, forwarder and
   existing queues are preserved. New stacks default to 03:00 Singapore daily; pass
   `--maintenance-schedule 'cron(0 19 * * ? *)'` to explicitly set that time on an
   update. An omitted schedule preserves an existing stack parameter.
3. These review fixes **do** change shared code and the frontend timeout.
   Rebuild/deploy the frontend for 55 seconds and coordinate rebuilding every
   service/Lambda image that bundles `@crm/shared` for the 20/40/50-second behavior
   and DB 503 mapping. Existing running images do not pick up workspace edits.
   Review the shared effects with the team. Roll out these callers before a
   separately approved ALB reduction; leave shared compute/AMI changes out.
4. Exercise creation, disable, logout, password change/reset, duplicate queue
   delivery and transient Cognito failure. Verify failed jobs retry and completed
   jobs are acknowledged. Monitor the identity dead-letter queue; inspect/redrive
   failures rather than treating an empty source queue as proof of completion.
5. Before accepting the event route, test real Cognito API and hosted-login events
   (failed password/MFA, successful login and credential changes) against the
   deployed pool. Confirm forwarder invocations, projected queue delivery and one
   deduplicated DB row per source event, without falsely claiming success from a
   redirect. Repeat a source event and test a consumer failure in an isolated
   environment; verify retry then one committed row. In a test environment, bypass
   one live delivery and trigger maintenance with
   `{"version":1,"kind":"maintenance"}` to verify history catch-up and retained
   credential cutoffs. A full daily schedule test should show one shared scheduled
   delivery and no hourly per-task import. Do not claim live coverage from unit
   fixtures alone.
6. Stop app traffic and SQL/query-editor polling. Close logged-in tabs because
   automatic token refresh also counts as traffic. Wait for pool cleanup plus the
   configured idle interval. Check CloudWatch `ServerlessDatabaseCapacity` on
   both Aurora instances for zero; use RDS pause/resume events as supporting
   evidence. Repeated diagnostic SQL queries can prevent pause or wake it again.
7. From the paused state, test the first DB-dependent login request, callback,
   later requests, and the connecting indicator. In an isolated environment,
   make the DB unavailable and verify a bounded acquisition failure and no late
   client leak. Never interrupt the shared production DB for this test.

Local automated tests cover idle intervals, bounded acquisition and late-client
cleanup, queue acknowledgment/retry, post-commit notifications, rollback,
maintenance catch-up and existing authorization/audit behavior. They cannot
prove that the deployed Aurora cluster pauses; that requires steps 6 and 7.

### Separate ALB-only procedure (future approval required)

After the revised images/frontend are accepted, obtain `crm-compute-AlbArn` from
CloudFormation exports and read its current attributes. A separately approved
`aws elbv2 modify-load-balancer-attributes` call targeting **only**
`idle_timeout.timeout_seconds=60`, followed by `describe-load-balancer-attributes`,
changes no SSM parameter, launch template or ECS host. Record before/after values
and the ARN in the change record. Rollback is the same single-attribute operation
back to the recorded value (currently 120).

This direct adjustment intentionally leaves drift against the deployed compute
template until its next reviewed update; the repository template already says 60.
Record that drift rather than running an unreviewed stack deploy to clear it.
At the next shared-compute maintenance window, reconcile the deployed template,
pin/verify the intended existing AMI and inspect a change set for launch-template,
Auto Scaling or host changes before execution. No ALB or stack mutation was made
while preparing these review fixes.

References: [CloudTrail events in EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail.html),
[Cognito event delivery](https://docs.aws.amazon.com/eventbridge/latest/ref/events-ref-cognito-idp.html),
[Cognito CloudTrail event types](https://docs.aws.amazon.com/cognito/latest/developerguide/logging-using-cloudtrail.html),
[trail selector limits](https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_AdvancedFieldSelector.html).
