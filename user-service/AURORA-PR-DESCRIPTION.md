# Allow Aurora to pause and handle database resume

Background workers previously woke Aurora repeatedly while idle. Identity work
now commits a durable job before queue notification; Cognito authentication
observations arrive through CloudTrail → EventBridge → a sanitizing forwarder →
SQS. The five-second worker tick remains and polls SQS only when there is no work.
Empty identity, recovery, audit and maintenance polls acquire no DB connections.

One shared maintenance rule runs daily at **03:00 Singapore / 19:00 UTC**,
`cron(0 19 * * ? *)`, plus intentional startup maintenance. It reconciles durable
jobs, cleans expired rate limits and imports missed history through bounded
continuations. Each catch-up pass retains its fixed horizon, preventing perpetual
continuations as the clock advances. Live and historical events share transactional
event-ID dedupe and event-time credential cutoffs; live events do not advance the
history cursor.

Identity reconciliation also retains a fixed cutoff and an advancing job-ID
bookmark across deliveries. Failed or locked jobs cannot refill the same scan
forever; they remain durable for a later run. Eligibility is rechecked under the
row lock, and local fallback preserves continuation state too.

The review fixes cap local identity attempts at three before daily recovery,
preserve bounded SQS retries, add the identity DLQ alarm and verify all three queue
URLs. Timeouts are ordered: 20 s DB attempt < 40 s acquisition < 50 s cross-service
status lookup < 55 s frontend < 60 s ALB template. Status reads may retry one
connection failure within their overall budget; HTTP errors are not retried in
this mode. Exhausted transient DB acquisition returns 503, with late-client cleanup
and no SQL/transaction replay.

The deployed inline forwarder is retained as a proposed organization/invocation
exception because it removes sensitive event bodies before they enter the app
queue and its DLQ. Actual inline-code tests guard allowlist/fixture parity with
worker normalization. The separate delivery-failure DLQ remains restricted raw
evidence. The team's exact AGENTS.md rule 6 was unavailable in this checkout, so
maintainer confirmation remains. Regional account-management trail ownership
also needs a team decision; the deployed trail and generated-name retained bucket
are preserved. The five-second short-poll volume is an accepted tradeoff.

## Deployment

- Deploy the reviewed user-service template/image together; verify
  `IDENTITY_JOB_QUEUE_URL`, `AUTH_AUDIT_QUEUE_URL` and `MAINTENANCE_QUEUE_URL` against
  stack outputs. Keep the existing production origin, daily schedule and empty
  `RecoveryAuditStackName`. No DB migration is needed.
- Rebuild the frontend and other images bundling `@crm/shared` for the changed
  timeouts/error contract. Coordinate the shared-library review with their owners.
- **No crm-compute deployment is required.** The local ALB template is restored
  to 60 s, but today's live value remains 120 s. After caller rollout/acceptance,
  use a separately approved ALB-only attribute change and record temporary stack
  drift. Do not refresh SSM AMI/replace ECS hosts just to change this timeout.
- This review preparation is uncommitted and undeployed. Commit, rollout, merge
  and publishing remain under the user's control.
- New workers accept existing maintenance messages; old workers reject the new
  reconciliation bookmark. Mixed-version delivery can be delayed by 15 minutes.
  If rolling back for longer, inspect the maintenance DLQ and preserve/redrive
  these continuations after compatible workers return.

## Validation and remaining acceptance

- Earlier full workspace tests: **782 JavaScript passed, 6 client DB integration tests
  skipped** (no disposable `CLIENT_TEST_SOCKET`); **16 Python passed**. Shared/user
  subsets: 62/98 passed. The LF/CRLF regression cases each execute all 14 actual
  forwarder/recovery tests successfully.
- After the reconciliation fix, user-service/shared suites passed **168 tests**
  (106/62). Virtual-clock regressions cover slow failures, locked rows, large
  backlogs and later/local runs. An isolated real PostgreSQL integration check
  passed with 1,205 failed jobs, duplicate deliveries, deferred new work and actual
  row locking; the temporary cluster was removed afterward.
- Frontend production build and CloudFormation lint of service, compute and
  recovery templates passed; all-three-queue verification passed seven local
  missing/wrong/correct binding fixtures.
- On deployed `6f65b1a` / task definition `crm-user-service:6`, created the designated
  test Admin, verified its real sign-in/protected profile, disabled it through the
  application and observed an existing-session protected request rejected.
  Cognito confirmed `Enabled=false`; a scoped SQL read confirmed CREATE, SIGN_OUT
  and DISABLE jobs Complete with one attempt each. This validates the deployed flow, not these
  undeployed review fixes; repeat after rollout.
- Fresh regional checks found the one active visible service trail, daily schedule,
  empty relevant source/DLQs and four existing failure alarms OK. The updated
  deployment helper passed queue/routing/task health checks but stopped at its
  final recent-JSON-log assertion for one idle task; it is not a full live pass.
- Still required: team agreement on the forwarder exception/trail ownership,
  reviewed rollout, fresh Aurora pause/resume acceptance and the team's live
  auth-suite. Recovery PostConfirmation auditing remains unconfigured. Yesterday's
  live event, duplicate and maintenance checks are historical evidence only.

Detailed item-by-item handoff and local evidence: `AURORA-REVIEW-HANDOFF.md`.
