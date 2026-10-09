# Authentication auditing and bounded replay

Confirmed hosted password recovery now has a separate [post-confirmation delivery path](RECOVERY-AUDIT.md).
The CloudTrail limitations below remain true for CloudTrail observations; the new source supplies
a confirmed subject and completion time without inferring either from a redirect.

The importer reads Cognito CloudTrail history with the existing read-only AWS profile/task
permission (`cloudtrail:LookupEvents`). It writes audit rows and source-event deduplication
in one PostgreSQL transaction. Scheduled imports keep the five-minute delivery buffer,
ten-minute cursor steps and twenty-minute overlap. The importer/replay advisory lock
prevents concurrent imports. No raw request/response body, password, reset code, MFA secret,
OAuth state, session cookie or token is stored. Error messages are used only as a failure
signal; their text is discarded. Fixtures replace all original private values.

## Event interpretation

| Evidence | Stored interpretation |
|---|---|
| `Login_Error_POST`, `Error_GET`, errorCode, errorMessage, or HTTP status >=400 | Failure, even if a redirect also exists |
| HTTP 200 from Token_POST/Beta_Token_POST | Success of token exchange; not separate proof of MFA or a fresh login |
| Explicit HTTP 200 metadata for API ChangePassword/ConfirmForgotPassword | Confirmed API credential change |
| Hosted password/MFA submissions with 200/302, page views, missing outcome metadata | Observed; outcome unconfirmed |

The case-sensitive allowlist covers classic hosted UI and managed-login names separately,
including classic Login_GET, Mfa_POST, MfaRegister_POST, ResetPassword_POST, recovery endpoints
and Logout. ResetPassword is labeled RequiredPasswordReplacement, distinct from
ForgotPassword/ConfirmForgotPassword recovery. The live ResetPassword examples are not
proof of a forgotten-password recovery test.

The configured pool/client/domain is matched only in known metadata fields; conflicting
identifiers are rejected. For access-token APIs that omit these identifiers, ChangePassword
and GlobalSignOut candidates require a matching local Cognito subject. UUID-shaped subject
metadata is mapped to local user IDs; absent or conflicting subjects remain explicitly
unknown. No correlation by adjacent timestamps, IP address, username, hidden request value
or IAM principal is attempted. An administrative API's target subject is not attributed as
the administrator: its actor is `unknown:aws-actor`. The schema currently uses UUID user IDs;
unrecognized subject shapes cannot be mapped. Unmapped valid subjects are retained as such.

## Credential changes and session safety

Direct successful password-change and recovery routes retain their transactional cutoff,
audit write and durable global-sign-out job. SDK failure does not create a success/revocation.
Cognito changes and PostgreSQL commits cannot form a distributed transaction; a database
failure after a remote success still needs operational investigation.

For **positively confirmed imported API credential changes**, the importer advances
`credentials_valid_after` to the source event's time using GREATEST. It does not enqueue a
current-time global sign-out, in normal polling or replay. API/refresh/shared status checks
compare the signed access token's `auth_time` with this cutoff, so refreshed tokens from an
older authentication do not bypass it via a newer `iat`. Later authentications remain valid;
missing `auth_time` is rejected when a credential cutoff exists. Equality is rejected at
Cognito's one-second timestamp precision. Shared status caches include both timestamps;
other services retain their existing maximum 30-second status-cache delay.

**Limit:** the inspected classic password events contain redirects, no conclusive outcome,
and sometimes no subject. The importer records those observations but cannot safely infer
a successful change or apply a user-specific cutoff. Likewise, an API event with null/empty
response and no error is only Observed unless explicit success metadata is available. The
HTTP-200 API cases are synthetic regression tests, not demonstrated live event shapes.
Full external password-change/recovery revocation acceptance requires interactive evidence
or an additional trustworthy outcome source. No passwords or MFA interactions were automated.

## Replay

From `user-service`, using its runtime database credential and authorized read-only CloudTrail
profile, supply both UTC/offset timestamps explicitly:

```sh
npm run audit:replay -- 2026-10-09T12:00:00Z 2026-10-09T18:20:00Z
```

Choose a window within CloudTrail's last 90 days, at most 24 hours, ending at least five
minutes ago. Each transaction is limited to 200 pages (50 source events/page); if exceeded,
it rolls back and the operator must split the window. Repeating/overlapping a window is safe:
source IDs deduplicate across replay and polling. A busy importer asks for a retry. Replay
never advances or rewinds the regular cursor. A page/network/audit error rolls the transaction
back, including deduplication. Existing audit records are append-only, so replay does not
rewrite previously imported records with older classifications/actor labels.

Verified locally on 10 October: the example window (9 October 20:00–10 October 02:20 Singapore)
inserted 82 previously omitted events over four pages; its second run inserted zero. Included
were four Login_Error_POST failures, four Login_GET 401 failures and three Mfa_POST failures
whose source had errorMessage but no errorCode and HTTP 302. All three ResetPassword_POST
events remained Observed without an actor. The 10 existing jobs stayed unchanged; no credential
cutoffs were inferred from those ambiguous events. Total audit rows after replay: 222.

## Sources and remaining acceptance

AWS documents classic/managed-login names and user-subject metadata in
[Cognito CloudTrail logging](https://docs.aws.amazon.com/cognito/latest/developerguide/logging-using-cloudtrail.html).
Its [example events](https://docs.aws.amazon.com/cognito/latest/developerguide/understanding-amazon-cognito-entries.html)
show nested response status and redacted request fields. The
[ChangePassword](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_ChangePassword.html)
and [ConfirmForgotPassword](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_ConfirmForgotPassword.html)
APIs document successful HTTP 200 empty-body responses; CloudTrail does not necessarily retain
that status. [Access-token claims](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html)
define authentication time separately from token issuance time.

Live success, failed MFA, initial invitation replacement, forgotten-password recovery,
recovery-code expiry/reuse and retained-token denial still require separate acceptance checks
with the user handling passwords/MFA. Historical failure evidence confirms ingestion, not the
full interactive acceptance matrix. CloudTrail remains delayed/best-effort evidence rather
than a synchronous audit guarantee.
