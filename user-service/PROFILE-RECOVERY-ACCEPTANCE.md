# My Profile and recovery acceptance

Implementation/check status on 10 October 2026. Use a non-root test account whose inbox and TOTP authenticator you control. Enter passwords and recovery codes directly in the application/Cognito, never in chat, test notes, screenshots or logs.

## Checks completed

- My Profile uses authenticated GET/PUT `/api/users/me` and PUT `/api/users/me/password`.
- HTTP tests reject unauthenticated/service callers for password changes and reject role, status, root flag, email and user-ID mass assignment on self-profile updates.
- Local PostgreSQL integration checks confirm first/last-name before/after audit rows, denial of another Agent's update, timestamped password/reset events without credential values, session cutoffs and durable sign-out jobs. Fixtures roll back; Cognito is stubbed in this check.
- Browser API tests cover session clearing, waiting for token refresh, rejecting a late refresh after logout, and correction after a rejected password policy.
- Unit tests simulate Cognito CodeMismatchException and ExpiredCodeException; both reject without success audit/revocation. These are not live proof of single-use or expiry.

Run from the repository root:

```sh
node --test frontend/tests/*.test.js shared/tests/*.test.js user-service/tests/*.test.js
node --env-file=user-service/.env user-service/tests/profile.integration.js
npx --no-install tsc --noEmit -p frontend/tsconfig.json
npm run build --workspace frontend
```

## Interactive checks still pending

Keep user-service, its worker/importer and the frontend running. Start at `http://localhost:5173`. Record only the test account's user ID, action times with timezone, visible outcome and relevant audit record IDs.

1. **Profile:** sign in, open My Profile, change a first/last name, save and reload/sign in again. Confirm persistence and the header name. As an authorized Admin, check Audit Trail for the target ID: separate changed-name entries must show before/after and the correct actor. Restore the test name if desired (also audited).
2. **Password change:** on the test account, submit an incorrect current password once; it must fail without a success event. Then use the correct current password and a matching compliant new password. Expect sign-out; sign in with the new password and TOTP. In Audit Trail expect `PASSWORD_CHANGED` with actor/target/time and no credential values. The old password must no longer sign in. Allow the sign-out job to complete if an immediate login reports session synchronization pending.
3. **Recovery success:** sign out, choose Sign in with Cognito → Forgot your password?, request a code, submit that code with a new compliant password, then sign in with the new password and TOTP. Record the visible success and UTC/local time. This must be forgotten-password recovery, not an invitation's initial password replacement.
4. **Single use:** attempt to submit that same successfully consumed code again through the recovery confirmation flow, without requesting another code. Expect rejection. If the hosted page no longer permits this submission, mark this check pending; a second code invalidating the first is not proof of single use. Do not place recovery codes in command-line arguments or save network captures containing credentials.
5. **Expiry:** request a fresh unused code; record its issuance time, wait over one hour (a small margin helps), then submit it without requesting any replacement. Expect rejection. A random wrong code, a previously consumed code or changing the computer clock does not demonstrate expiry. AWS documents a one-hour recovery-code lifetime in [password recovery](https://docs.aws.amazon.com/cognito/latest/developerguide/managing-users-passwords.html).
6. **Recovery audit:** with the confirmation trigger and queue consumer configured, use an authorized Admin’s Audit Trail to inspect the target user ID after the worker imports the event. Expect `PASSWORD_RESET`, `Success`, evidence `CognitoPostConfirmation`, actor/target equal to the Cognito user ID, and the confirmation time. Record its audit ID without secrets. CloudTrail may also show separate **Outcome unconfirmed** observations; these do not replace the confirmed record. If the confirmed row is absent, inspect the queue, worker warnings and alarms; leave acceptance open.

| Live criterion | Status |
|---|---|
| Name edit visible after reload; audit before/after | Pending user check |
| Password change and subsequent sign-in; audit event | Pending user check |
| Forgotten-password recovery and subsequent sign-in | Pending user check |
| Same consumed code rejected | Pending user check |
| Unused code older than one hour rejected | Pending user check |
| Conclusive, attributable recovery-completion audit | Confirmation pipeline implemented; live reset check pending |

## Confirmed recovery evidence

A post-confirmation Lambda now supplies a trustworthy completion source for the existing hosted screen. See [confirmed recovery auditing](RECOVERY-AUDIT.md) for infrastructure, setup, retries and failure handling. CloudTrail alone remains insufficient; the new trigger must be deployed and the consumer configured. Automated tests and local database integration pass, but a real hosted reset still needs to demonstrate end-to-end delivery. No custom recovery screen is required.
