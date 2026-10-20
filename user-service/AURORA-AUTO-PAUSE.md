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
  with 30-second backoff after failure. SQS redelivers unacknowledged messages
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
  Duplicate maintenance deliveries are safe through job row locks and importer
  advisory locks/cursor/deduplication.
- Maintenance reconciles up to 1,000 pending identity jobs per delivery, removes
  expired rate-limit rows and imports up to six ten-minute cursor windows. Larger
  job or audit backlogs publish continuations before acknowledging the current
  message and keep going until caught up, even after more than a day offline.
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

## Coordinated timeouts

| Layer | Timeout |
| --- | --- |
| PostgreSQL connection attempt | 30 seconds |
| Connection acquisition, including retries and delays | 60 seconds overall |
| Other services checking status with user-service | 75 seconds, no HTTP retry |
| Frontend API requests using the session helpers, including uploads | 90 seconds |
| Shared ALB idle connection | 120 seconds |

Only connection acquisition is retried. SQL, transaction callbacks and full
authentication actions are not replayed. If a driver returns a client after the
acquisition deadline, it is destroyed rather than leaked or used. The login UI
keeps its busy state and explains that connecting can take a moment.
These limits allow wake-up; they are not end-to-end execution deadlines for all
SQL or external Cognito operations. Extended dependency outages can still fail.

## Deployment and verification

1. Review/deploy the shared compute template to apply the ALB timeout. Preserve
   existing stack parameters and review its other pending changes separately.
2. Deploy the updated user-service stack/image together through
   `infrastructure/services/user-service-deploy.py`. In addition to the existing
   identity queue it creates the trail/log bucket, filtering Lambda, event rule,
   audit and maintenance queues/DLQs, alarms and daily rule. The new image requires
   `MAINTENANCE_QUEUE_URL` and `AUTH_AUDIT_QUEUE_URL`; an image-only rollout is
   insufficient. Preserve `RecoveryAuditStackName`. No DB migration is required.
   New stacks default to 03:00 Singapore daily; pass
   `--maintenance-schedule 'cron(0 19 * * ? *)'` to explicitly set that time on an
   update. An omitted schedule preserves an existing stack parameter.
3. The earlier timeout release required rebuilding the frontend and other callers.
   This event/daily-maintenance change only needs user-service and its stack; it
   does not change frontend code, API paths or the existing timeouts.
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

References: [CloudTrail events in EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail.html),
[Cognito event delivery](https://docs.aws.amazon.com/eventbridge/latest/ref/events-ref-cognito-idp.html),
[Cognito CloudTrail event types](https://docs.aws.amazon.com/cognito/latest/developerguide/logging-using-cloudtrail.html),
[trail selector limits](https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_AdvancedFieldSelector.html).
