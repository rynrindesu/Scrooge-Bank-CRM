# CRM Frontend

This is the React/Vite frontend for Scrooge Global Bank CRM. Login, session refresh, logout, **Admin Management**, **Agent Management**, **My Profile** and **Audit Trail** use the real user-service API. The dashboard and other screens still use the Figma prototype store.

## User management

`src/ManagedUsersPage.jsx` provides the shared listing, invitation and detail screens in plain JavaScript with JSX. `src/AdminsPage.jsx` selects the account type, and `src/pages.tsx` exports both pages for existing navigation. Root Admin manages Admins. All Admins, including Root Admin, can list and view all Agents; only the ordinary Admin who created an Agent can edit or disable it. These screens use API records directly, not prototype users.

- Lists managed users with server-side status filtering and pagination (20 per page).
- Creates Admins or Agents with Cognito invitations, showing success only after the API confirms creation. Email delivery itself is not guaranteed by the API response.
- Preserves each submitted payload and idempotency key in tab session storage, scoped to the signed-in manager and account type. An interrupted response can be retried with the same key after reauthentication or a reload. Known pending jobs are polled every five seconds, up to 12 times before requiring a manual check. Closing the tab clears this recovery record, so check the directory before submitting the same account again.
- Updates first/last name only and requires a reason for disabling. API errors remain visible and do not produce optimistic success notices.
- Omits prototype-only delete, enable, reset-email and resend-invitation controls. Self-service password recovery remains available through Cognito's sign-in flow.

The older Agent Details overview opened from a client profile is read-only. Its simulated edit, password-reset, enable/disable, invitation-resend and client-reassignment controls have been removed. Use Agent Management for API-backed account changes.

Creation tracking lives in `src/api/admin-creation.js`; HTTP calls and session tokens live in `src/api/users.js`. Tokens are never saved in session storage. PostgreSQL stores authoritative users and audit entries.

## My Profile and password recovery

All roles can open My Profile. `src/MyProfilePage.jsx` loads their real `/api/users/me` record and edits first/last name only. Saving updates the signed-in display name after API confirmation. Email, role and status are read-only; the API also rejects unsupported fields.

Password changes require the current password, new password and confirmation. The API delegates password verification/policy to Cognito, writes a timestamped event without password values, revokes CRM sessions and queues global sign-out. On success the browser clears its in-memory tokens and visits Cognito logout to clear its hosted session before signing in again. Only a fixed success-message marker is saved in session storage. Password inputs clear before submission; passwords never enter the shared store or browser storage. A network/server error can leave the remote outcome uncertain, so the local session is cleared and the user is directed to sign in again or recover access.

Recovery stays on Cognito's sign-in page via “Forgot your password?”. See [the acceptance checklist](../user-service/PROFILE-RECOVERY-ACCEPTANCE.md) for successful reset, used/expired codes and audit evidence. Confirmed recovery auditing uses the Cognito post-confirmation trigger and queue consumer described in [RECOVERY-AUDIT.md](../user-service/RECOVERY-AUDIT.md). Automated checks do not prove live email delivery, code expiry/reuse or end-to-end trigger delivery.

## Audit Trail

`src/AuditPage.jsx` reads real user-account and authentication records from `GET /api/audit`; it never falls back to browser audit data. Root Admin sees all user-service records. Ordinary Admins see their own activity, records about themselves, and records whose actor or target is an Agent. Unattributed system/authentication records are Root-only unless their target is in the Admin's permitted scope. Agents and service clients cannot access the endpoint.

The page provides action, exact actor/target ID and local-date filters, cursor-based Previous/Next pagination, Refresh, and record details with before/after values. Names are current display names; IDs are the recorded identities. Cognito's `Observed` result appears as “Outcome unconfirmed”, never as successful authentication. SQL audit reads are themselves logged. Client/transaction/other-service audit records are not included until those backends are connected.

Verify from the repository root:

```bash
node --test frontend/tests/*.test.js
npx --no-install tsc --noEmit -p frontend/tsconfig.json
npm run build --workspace frontend
```

For a live check, start user-service and frontend, sign in at `http://localhost:5173` as Root Admin, then open Admin Management. Create an Admin using an email you control and confirm its invitation. Sign in as that Admin and create an Agent through Agent Management. Confirm both records persist after refreshing their lists, name edits save, and disabling requires a reason. An Admin can view another Admin’s Agents, but cannot edit or disable them. Verify pending creation/retries, duplicate-email errors and pagination in development. Automated tests use simulated API responses; a real invitation flow must still be checked.

## Local development

Run these commands from the repository root:

```powershell
npm install
npm run dev --workspace frontend
```

Create a local `frontend/.env` from `.env.example` when connecting to backend services. Only public `VITE_` values belong in this file.

## Production build

```powershell
npm run build --workspace frontend
npm run preview --workspace frontend
```

The production files are generated in `frontend/dist/`.

## AWS deployment

Deploy the infrastructure from the repository root after AWS credentials and the target region are configured:

```powershell
aws cloudformation deploy `
  --template-file infrastructure/frontend.yaml `
  --stack-name crm-frontend `
  --region ap-southeast-1
```

Build and deploy the app using the stack outputs. Set the production API URL before building because Vite embeds this value in the static bundle:

```powershell
$env:VITE_API_URL = "https://api.itsag3t1.com"
bash frontend/scripts/deploy.sh
```

The script reads `BucketName` and `DistributionId` from the `crm-frontend` stack. Hashed assets receive one-year immutable caching; `index.html` receives `no-cache` and is invalidated after upload.

The S3 bucket is private. CloudFront reads it through Origin Access Control. The CloudFormation stack also maps 403 and 404 responses to `index.html` so client-side routes such as `/clients/123` survive a browser refresh.

The frontend is served at `https://app.itsag3t1.com`; the default CloudFront hostname remains available as a fallback. For local user-service development, override `VITE_API_URL` with `http://localhost:3001` in your uncommitted `frontend/.env`. Never publish a build whose API URL points to `localhost`.

## Client visibility (10 October permission update)

Agents see only clients whose immutable `createdBy` matches their signed-in user ID. Assignment (`agentId`) no longer grants visibility. Manual and document-assisted creation both stamp the signed-in creator; updates cannot change it. The shared view also filters related accounts, transactions, documents, risk, tasks, goals and summaries. Admin client visibility remains unchanged.

Prototype data is preserved across reloads. Legacy saved clients without a recorded creator are hidden from Agents; do not infer their original creator from their current assignment. Admins can still view them.

This is a UI rule for browser-stored prototype client data, not server-side isolation. No client-service backend exists in this repo yet. Its API must set `created_by` from the verified caller, preserve it across reassignment, and enforce this filter on every client/detail/related-record endpoint before real client data is used. The user-service's all-Agent read rule and creator-only edit/disable rule are enforced by the backend now.
