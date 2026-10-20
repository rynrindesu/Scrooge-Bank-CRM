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
  hourly reconciliation of the durable DB jobs. This rare case can take up to
  an hour; local access is blocked immediately by disabled status, revocation
  cutoffs and pending synchronization checks. Queue delivery alone is not an
  atomic outbox guarantee. If sub-minute recovery across that crash window is
  required, use a separate durable outbox relay/event pipeline.
- Reconciliation processes up to 1,000 candidate jobs per pass. CloudTrail runs
  on startup/hourly, advancing up to 24 ten-minute cursor windows per pass to
  catch up. It preserves the existing transaction, overlap, advisory lock,
  deduplication and historical event-time credential cutoff behavior.
- Rate-limit garbage collection runs on startup/daily. Authentication still
  resets expired ten-minute buckets on each request, so infrequent deletion
  does not weaken the rate limit.
- Confirmed recovery auditing remains independent and queue-driven. A missing
  optional recovery stack still means hosted-reset confirmations are not wired;
  this change does not deploy or enable that pipeline.

Hourly maintenance intentionally wakes Aurora. It can pause between those runs;
the goal is not to stay paused indefinitely while background obligations exist.
Each ECS task schedules maintenance relative to startup, so two tasks may run
their hourly passes at different times. Redeployment/startup also accesses the DB.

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
2. Deploy the updated user-service stack/image together. Its template creates an
   encrypted identity queue and dead-letter queue, grants only queue-scoped send,
   receive and delete permissions, and injects `IDENTITY_JOB_QUEUE_URL`.
   A production worker refuses to start without this URL. No DB migration is
   required. Local development may leave the URL empty; notifications use known
   in-process IDs, with startup/hourly DB reconciliation after process loss.
3. Rebuild/redeploy the frontend. Services calling user-service also need the
   updated shared library to use the longer status-check timeout.
4. Exercise creation, disable, logout, password change/reset, duplicate queue
   delivery and transient Cognito failure. Verify failed jobs retry and completed
   jobs are acknowledged. Monitor the identity dead-letter queue; inspect/redrive
   failures rather than treating an empty source queue as proof of completion.
5. Stop app traffic and SQL/query-editor polling. Close logged-in tabs because
   automatic token refresh also counts as traffic. Wait for pool cleanup plus the
   configured idle interval. Check CloudWatch `ServerlessDatabaseCapacity` on
   both Aurora instances for zero; use RDS pause/resume events as supporting
   evidence. Repeated diagnostic SQL queries can prevent pause or wake it again.
6. From the paused state, test the first DB-dependent login request, callback,
   later requests, and the connecting indicator. In an isolated environment,
   make the DB unavailable and verify a bounded acquisition failure and no late
   client leak. Never interrupt the shared production DB for this test.

Local automated tests cover idle intervals, bounded acquisition and late-client
cleanup, queue acknowledgment/retry, post-commit notifications, rollback,
maintenance catch-up and existing authorization/audit behavior. They cannot
prove that the deployed Aurora cluster pauses; that requires steps 5 and 6.
