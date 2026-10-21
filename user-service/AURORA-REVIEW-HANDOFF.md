# Aurora auto-pause review handoff — 21 October 2026

Prepared on `fix/user-service-idle`, based on
`6f65b1a09f4ea23726a051a327e113a6952c6e32`. All changes are **uncommitted** for
the user's review. Nothing was pushed, deployed, merged or published. The only
live writes were the explicitly authorized designated-account acceptance flow
(creation, user-performed onboarding/sign-in and disabling), plus its normal
application audit/queue effects. No existing real user was disabled.

## Review items

| Item | Result |
| --- | --- |
| 1 | DB attempt 20 s; DB acquisition 40 s; cross-service status lookup 50 s overall; frontend 55 s; ALB template restored to 60 s. Comments and deployment docs updated. Live ALB remains 120 s; no compute deploy occurred. |
| 2 | Known in-memory jobs get at most three attempts, including null/Pending/locked/throw outcomes, with 30 s backoff. Success removes immediately; exhaustion forgets only the local entry. Durable DB jobs remain for startup/daily reconciliation. Existing SQS visibility/redrive settings remain: 180 s and 10 receives. |
| 3 | Added `IdentityJobFailureAlarm` on visible messages in `IdentityJobDeadLetterQueue`, following the existing DLQ alarms. It becomes the fifth service-stack alarm when deployed. No notification target is configured, consistent with existing alarms; account allowance/cost is not assumed. |
| 4 | Draft PR description is in `AURORA-PR-DESCRIPTION.md`: event-driven import, daily 03:00 SGT maintenance, five-second SQS tick, precise rollout requirements and current validation. |
| 5 | Completed creation/sign-in/protected-profile/disable/existing-session rejection for the designated test identity on deployed release `6f65b1a`, not these undeployed fixes. See live evidence below. Repeat after the reviewed rollout to validate the new release. |
| 6 | Proposed documented exception retains the deployed sanitizing inline Lambda and EventBridge invocation. It prevents raw event bodies reaching the application queue/DLQ. Duplicate producer/worker scope checks intentionally protect different boundaries, with actual inline-code allowlist/fixture parity and secret-stripping tests. Exact rule 6 text was unavailable: no nonempty applicable AGENTS.md exists here; maintainer confirmation remains. No resource removal/stack migration was attempted. |
| 7 | Fresh regional inventory including shadow trails found only `crm-user-service-auth-audit`, actively logging regional read/write management events, excluding KMS/RDS Data API. Service-versus-platform ownership, retention operations and cost remain a team decision. This snapshot does not establish global account/organization billing coverage. Trail preserved. |
| 8 | Status GET retries one recognized connection failure after 200 ms within a single 50 s budget, including token acquisition, delays, fetch and body reads. No HTTP status retries or 401 token-refresh replay in this mode; generic timeouts and writes without idempotency keys are not replayed. Other HTTP-client defaults remain. |
| 9 | Exhausted transient DB acquisition raises safe `AppError('DEPENDENCY_UNAVAILABLE')` / 503. Connection capacity error `53300` is now transient. Invalid credentials and other non-transient failures retain existing handling. Late clients are destroyed; SQL and transaction callbacks are never retried. Rounded up the deadline timer to avoid premature expiry starting an extra attempt. |
| 10 | Deployment verification compares identity, audit and maintenance URL bindings with stack outputs. README now names all three. Seven local verifier fixtures accepted correct bindings and rejected missing/wrong values for each queue. |
| 11 | Both inline-YAML test extractors normalize CRLF. A regression suite builds temporary LF and CRLF copies of the actual two templates and runs all 14 forwarder/recovery tests against each. Both pass; repository files are not rewritten by the checks. |
| 12 | Preserved the deployed generated-name `AuditLogBucket` and its retention/encryption/privacy settings. An explicit conventional name would replace it; exception recorded in template/docs. |
| 13 | Accepted the short-poll tradeoff: approximately 4.15 M receives per 30 days for four queues/two tasks/five seconds; approximately 3.11 M with recovery unconfigured. Request estimates are not a bill; the reviewer's rough $1 estimate was not treated as verified pricing. No polling architecture change. |
| 14 | Shared effects and rollout dependencies are summarized below for team review. No messages were sent to teammates or the original chat. |

## Live acceptance and current state

The user designated `delroysfih@vomoto.com` and explicitly approved a test Admin
because the Root Admin session may create only Admins. Display name:
**Aurora Review Test**; subject `393a855c-7091-70e6-97d7-b9aae4489358`;
Cognito username `crm-4f1cb5db-71aa-49a9-a407-ecca9bb3f6eb`.

1. Created through the application on 21 October at 14:45 SGT. The UI confirmed
   account creation and Cognito's invitation request, then listed it as Active.
2. The user completed the temporary-password change/authenticator enrollment.
   Observed the signed-in test identity and a fresh protected My Profile request
   displaying its exact email, subject, Admin role and Active state.
3. Root Admin disabled only this identity through the application's Disable
   Account flow. The detail page showed Disabled and confirmed access revocation.
4. Switched to the test's already-open session and requested Agent Management.
   Its protected request was rejected: “Your session ended. Sign in again to
   continue.” Cached profile text alone was not counted as a protected request.
5. Read-only Cognito checks found the same single subject, group Admin,
   `UserStatus=CONFIRMED`, `Enabled=true` before disable and `Enabled=false` after.
   At 15:00 SGT, a narrowly scoped SQL SELECT confirmed its CREATE, SIGN_OUT and
   DISABLE jobs were all Complete, each with one attempt and no last error;
   the local user remained Disabled. No secret values or token bodies
   were retrieved or saved in these evidence files.

At the 14:57 SGT read-only snapshot, `crm-user-service` was `UPDATE_COMPLETE`,
still on `crm-user-service:6` / `6f65b1a`; the daily schedule remained
`cron(0 19 * * ? *)`, origin `https://app.itsag3t1.com`, and
`RecoveryAuditStackName` remained empty. All seven identity/audit/maintenance/
delivery source and dead-letter queues had zero visible/in-flight messages, and
the four deployed failure alarms were OK. The new identity alarm is not deployed.
Live ALB timeout was 120 s; the one visible regional trail was actively logging.

The updated deployment verifier passed its trail, event rule, schedule, all-three-
queue bindings, current two-task/distinct-host/healthy-target and anonymous 401
checks, then **failed** its final “JSON logs in the last hour” check for one idle
task. Do not report the helper as a full live pass. No deployment or artificial
log-producing traffic was used to make this check green.

These checks validate the existing deployed account flow. They do not validate
the new code live, prove a fresh Aurora pause/resume cycle, prove every Cognito
flow, or cover hosted-reset PostConfirmation auditing, which stays unconfigured.
Yesterday's event/dedupe/maintenance results remain historical evidence only.

## Validation

The earlier review's `npm test` at the repository root exited 0, before the
additional reconciliation fix described below:

| Workspace | Passed | Skipped |
| --- | ---: | ---: |
| @crm/shared | 62 | 0 |
| user-service | 98 | 0 |
| client-service | 67 | 6 |
| documents-service | 68 | 0 |
| transaction-service | 107 | 0 |
| crm-extraction | 39 | 0 |
| @crm/ingestion | 341 | 0 |
| **JavaScript total** | **782** | **6** |
| mock-core-banking Python | 16 | 0 |

The six client integration cases require `CLIENT_TEST_SOCKET` pointing at a
disposable migrated PostgreSQL instance; no live client database was substituted.
The user-service total includes two outer LF/CRLF regression cases, each running
the actual 14-test forwarder/recovery suites in a child process (28 executions;
not added again to the table). HTTP fixtures ran with localhost networking allowed.

- `npm run build --workspace frontend`: passed.
- `cfn-lint` for `infrastructure/services/user-service.yaml`,
  `infrastructure/compute.yaml`, `infrastructure/recovery-audit.yaml`: exit 0,
  no diagnostics.
- Deployment-verifier queue fixtures: 7 passed, no AWS calls in those fixtures.
- `git diff --check`: passed.
- Fixed catch-up horizon code and its moving-clock regression are unchanged;
  that regression passed in the full suite.

### Follow-up: bound failed-job reconciliation

A subsequent review reproduced a remaining loop in daily identity reconciliation:
20 jobs failing after 3.1 seconds could be retried 3,000 times across 155 simulated
minutes and keep scheduling maintenance. The local three-attempt cap did not
cover this separate path.

The follow-up fix carries an original-send-time cutoff and an advancing job-ID
bookmark across maintenance deliveries. Each scan moves past failed and locked
jobs, rechecks eligibility under the row lock, and leaves failed durable jobs for
a later run. Local fallback keeps the same scan state. No migration is needed.

Validation of the follow-up:

- `npm test --workspace user-service --workspace @crm/shared`: **168 passed**
  (106 user-service, 62 shared), no failures or skips.
- New virtual-clock regressions cover the original 20 slow failures, more than
  1,000 slow failures, locked rows, idle intervals and later/local daily runs.
- New explicit opt-in `tests/reconciliation.integration.js` passed against a
  fresh, isolated PostgreSQL 15.19 Unix-socket cluster using the actual schema.
  Real jobs/worker/maintenance-queue code processed 1,205 permanent failures in
  two deliveries, once each; duplicate messages did not repeat them; a later run
  retried them; newly created jobs and actual row locks were handled correctly.
  The temporary server was stopped and removed. This was not an Aurora/live test.
- The prior full-workspace/build/infrastructure results above remain historical;
  this follow-up changes user-service runtime, tests and documentation only.

New consumers accept old queue messages. Old workers reject the new continuation
bookmark field; a mixed-version rollout may delay these messages for 15 minutes,
and a prolonged rollback may move them to the maintenance DLQ. Preserve their
state and inspect/redrive after compatible workers return. No rollout occurred.

Useful local evidence, outside Git:

- `/tmp/crm-aurora-review-all-tests.log` — final full workspace run.
- `/tmp/crm-aurora-review-before-disable.json` — 14:52 SGT snapshot.
- `/tmp/crm-aurora-review-current.json` — 14:57 SGT post-disable snapshot.
- `/tmp/crm-aurora-review-job-evidence.json` — 15:00 SGT durable-job verification.

## Shared-library review and safe rollout

Every image bundling `@crm/shared/db` gains the 20 s driver attempt / 40 s
acquisition limit and typed 503 on exhausted transient acquisition. Callers that
inspect raw `ETIMEDOUT` should review the new `DEPENDENCY_UNAVAILABLE` contract.
The existing schema, TLS, idle cleanup, query/transaction and release behavior
remain. `remoteUserStatusCheck` gains a 50 s total budget and one connection-only
retry. New HTTP-client options are opt-in; ordinary callers retain existing safe-
method/idempotency/status retry rules and token caching. Tests cover default
behavior, HTTP authorization errors, dropped connections, stalled token/body
reads, expiry during retry delay and preventing late token sends.

After review, the user decides whether/when to commit. The deploy helper requires
that reviewed commit and a clean tree; it builds the committed source, not these
uncommitted files. Deploy user-service template/image together for the new alarm
and worker changes. Preserve current production origin, schedule and empty recovery
stack. Rebuild the frontend and all shared-library consumer images for the new
limits; the helper deploys only user-service. No DB migration is required.

Do not deploy `crm-compute` for this release. After caller rollout/acceptance, a
separately approved ALB-only `modify-load-balancer-attributes` operation can set
only `idle_timeout.timeout_seconds=60`, with before/after verification and recorded
rollback to 120. This avoids refreshing the SSM AMI. Record the resulting drift
against the deployed compute template; reconcile it in the next planned compute
change after pinning/verifying the intended AMI and reviewing host consequences.
See `AURORA-AUTO-PAUSE.md` for details.

Before merge/deployment, the team still needs to accept the documented forwarder
exception against its current rule 6 and decide trail ownership. After rollout,
repeat designated-account acceptance and run a fresh quiet pause/resume test.
The user retains control of committing and deployment.

## Changed files

- Runtime: `shared/db/index.js`, `shared/auth/index.js`,
  `shared/http-client/index.js`, `user-service/src/identity-queue.js`,
  `user-service/src/jobs.js`, `user-service/src/worker.js`,
  `user-service/src/maintenance-queue.js`, `frontend/src/api/users.js`.
- Infrastructure/tooling: `infrastructure/compute.yaml`,
  `infrastructure/services/user-service.yaml`,
  `infrastructure/services/user-service-deploy.py`.
- Tests: `shared/tests/db.test.js`, `shared/tests/http-client.test.js`,
  `shared/tests/auth-revocation.test.js`,
  `user-service/tests/identity-queue.test.js`,
  `user-service/tests/event-forwarder.test.js`,
  `user-service/tests/recovery-audit.test.js`,
  `user-service/tests/inline-yaml-line-endings.test.js` (new),
  `user-service/tests/worker.test.js`, `user-service/tests/maintenance-queue.test.js`,
  `user-service/tests/reconciliation.test.js` (new),
  `user-service/tests/reconciliation.integration.js` (new).
- Documentation: `infrastructure/services/README.md`,
  `user-service/AURORA-AUTO-PAUSE.md`, this handoff (new),
  `user-service/AURORA-PR-DESCRIPTION.md` (new).
