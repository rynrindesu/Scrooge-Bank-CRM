# CRM Frontend

This is the React/Vite frontend for Scrooge Global Bank CRM. Login, session refresh, logout, **Admin Management**, **Agent Management**, **My Profile** and **Audit Trail** use the real user-service API. The Agent client list and profile now use Client Service. The dashboard and other unfinished screens still use the Figma prototype store.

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

`src/AuditPage.jsx` reads real user-account and authentication records from `GET /api/users/audit-logs`; it never falls back to browser audit data. Admin and Root Admin have identical visibility across all user-service audit records. Agents and service clients cannot access the endpoint.

The page provides action, exact actor/target ID, changed-field and local-date filters, an option to include general audit reads, page-number Previous/Next pagination, matching totals, Refresh, and record details with before/after values. Query fields use `crudAction`, `agentId`, `entityId`, `attributeName`, `from`, `to`, `includeAuditReads`, `page` and `pageSize`. Date bounds are inclusive; the final selected day ends at its last microsecond. IDs are displayed as stored.

Actor names and roles are resolved separately through the admin-only `GET /api/users/audit-actors` endpoint in batches of up to 100 distinct UUIDs across loaded services. The table and record details show `Name: <name>` with a role badge and a separate `User ID: <id>` line using current profiles, including disabled users; system/service identifiers show `System`. Missing profiles or unavailable lookups show `Unknown actor` while retaining the recorded ID and audit row. Refresh fetches current names again. Cognito's `Observed` result appears as “Outcome unconfirmed”, never as successful authentication. Successful reads are audited after fetching results. New matching records can shift results between pages.

The page also reads the other services' audit logs, each from its own endpoint built on the shared `listAuditLogs()` handler (`src/api/audit-logs.js`): `/api/admin/clients/audit-logs`, `/api/admin/transactions/audit-logs`, `/api/scoring/audit-logs`, `/api/admin/interactions/audit-logs` and `/api/onboarding/audit-logs`. A Service selector picks one service, which pages with Previous/Next as above, or All services (the default). All services calls every endpoint in parallel with the same filters, merges the rows newest first (then by `logId`), and replaces page numbers with Load more, which fetches the next page only from services that have more. Rows older than the oldest row loaded from a service that still has more pages are held back until Load more, so the merged order never changes. A service that fails, or has not mounted its endpoint yet, shows "<Service> audit records unavailable" while the others still show. Authentication event names and outcomes are shown for user-service rows only.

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

Create `frontend/.env` from `.env.example`. The default User Service address is the deployed API:

```dotenv
VITE_API_URL=https://api.itsag3t1.com
# VITE_API_URL=http://localhost:3001
```

To use a local User Service, comment out the deployed address and uncomment the
localhost address. Keep only one `VITE_API_URL` active. Restart Vite after changing
it, or rebuild and redeploy the frontend for a hosted website. When a local
frontend calls AWS, its localhost origin also needs matching backend CORS and
Cognito redirect settings. Only public `VITE_` values belong in this file.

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

## Client list and profile

`src/ClientsPage.tsx` keeps the Figma client table, profile header and grouped
full-details dialog. `pages.tsx` re-exports it for the existing navigation.
For Agents the API returns only their assigned clients; original creation
history does not grant access. Admins (and Root Admin) get the All clients view
instead, described below.

- `src/api/clients.js` calls Client Service using the existing in-memory login
  session from `src/api/users.js`. No client records or tokens are added to
  browser storage by these screens.
- Lists use server pagination (20 rows), with search restricted to the current
  page's full name, ID and email. No total portfolio count is inferred.
- Every profile opening calls `GET /api/clients/:clientId`. The backend records
  the Read audit before responding; the UI does not add a prototype audit entry.
- Full name is authoritative. Optional first/last names, nationality and country
  of birth display a dash when absent. Birth dates retain their calendar day.
- `+ New Client` first asks for the method (`src/NewClientChoice.tsx`): **AI-assisted**
  opens automated onboarding, **Manual entry** opens `src/NewClientForm.tsx` with an
  optional identity file. Each form's first screen has **← Change method**.
  It uses `POST /api/clients` and opens the saved profile only after a confirmed
  response. The Agent must review the details and any attached document before submitting.
- Automated onboarding, document viewing, goals, interactions, tasks,
  transactions, case summaries and churn risk retain placeholders. Review remains
  disabled. Unavailable counts are dashes, not fabricated zeroes.
- Edit (Agents, Active clients only) opens `src/EditClientForm.tsx`; see below.
- Empty, loading, retry, inaccessible-profile and expired-session states are
  explicit. Navigation cancels requests and ignores late responses. Returning
  to the list reloads current assignment rather than reusing a cached profile.

The older prototype views elsewhere in the app are not connected to Client
Service by this change. Their sample clients must not be treated as API data.

### Local connection

Use these public frontend settings (also in `.env.example`):

```dotenv
VITE_API_URL=http://localhost:3001
VITE_CLIENT_API_URL=http://localhost:3002
```

Restart Vite after changing environment values. Start the configured User Service
and Client Service in separate terminals, then start the frontend, from the repo
root:

```sh
npm run dev --workspace user-service
npm run dev --workspace client-service
npm run dev --workspace frontend
```

Each command stays running in its own terminal. Client Service still requires
its local database/schema and Cognito/service settings; see
`../client-service/README.md`. Set its `CORS_ALLOWED_ORIGINS` to the exact frontend
origin, normally `http://localhost:5173`. `localhost` and `127.0.0.1` are different
origins. Neither frontend setting synchronizes local data with Aurora.

### Validation

```sh
node --test frontend/tests/*.test.js
npm run build --workspace frontend
```

For isolated browser checks with Vite running, open
`/tests/client-screen.html`. Its banner identifies synthetic fixtures; it makes
no backend/AWS calls. It exercises the actual screen component through an
injected test API and is not an entry point in the production build.

Checked through computer use: next/previous pages, current-page search,
full-details dialog without another profile request, nullable identity fields,
visible disabled actions, empty lists, list/profile errors and retry, reassigned
client 404, expired session 401, Admin placeholder with no API call (now replaced by
the All clients list; its fixture scenario "admin" has not been re-checked visually), and leaving
a slow profile request without displaying its late result. Existing API/auth
tests verify token reuse, refresh, cancellation and late-session rejection.
Live Cognito-to-local-backend operation still requires a configured environment.

### Editing a client

Edit opens `EditClientForm.tsx`, prefilled from the loaded profile. It shares its
fields and client-side rules with the create form through `ClientFields.tsx`. Client
ID, assigned agent, status and verification are shown read-only, and the identity
type and number cannot be changed; document upload is not part of editing. Save is
enabled once something changes and sends only the changed fields (computed in
`src/client-edit.js`) with `PUT /api/clients/:clientId`. On success the profile
reloads from the API; Cancel discards the changes. Validation issues appear under
their fields, a duplicate email/phone message appears on both contact fields, and
other 400/409 messages appear at the top of the form.

### Accounts panel

The profile follows the prototype's workspace layout: a header with status and churn
risk on the right, followed by service-owned client panels. Goals, Interactions and
Tasks load and create durable records through interaction-service; Agents can add
records only for active clients assigned to them. Transactions and Case Summary are
still marked "Not available yet" rather than showing sample data.

`src/ClientAccounts.tsx` loads `GET /api/clients/:clientId/accounts`. Agents can open
and close accounts on their clients; Admins see the same card, table and details
read-only, without + Account or Close Account. The Accounts card shows the
first two accounts; clicking it opens the Accounts window (table with Account ID, Type,
Opened, Balance, Status and View, plus **+ Account**). View opens Account Details (ID,
type, status, opening date, initial deposit, current balance, currency, branch, closure
reason) with **Close Account**. Account IDs are UUIDs, so tables show the first block and
the details window shows the full ID. The balance trend and View Transactions need
transaction history and say "Not available yet". Each account shows its
balance in its own currency, for example
`SGD 84,210.55` or `-SGD 150.25`. `formatMoney` in `src/money.js` adds separators to
the decimal string itself; money is never converted to a JS number. A `null` balance
(transaction-service unavailable) shows "Balance unavailable". One line, "Balance as
of 16 Oct 2026", uses the earliest `balanceAsOf` in Asia/Singapore time and is hidden
when no balance is available. There is no total, because accounts can hold different
currencies. Closed accounts show their closure reason.

Open Account now asks for an initial deposit (0.00 or more), normalized to a
2-decimal string before it is saved for retry and sent. Close account (Agents, Active
accounts only) opens the shared reason dialog; on success the list reloads. 409 and
400 messages stay in the dialog; a 503 shows "Balance couldn't be checked right now.
Try again later."

### All clients (Admins)

When the signed-in user is an Admin, the Clients page reuses the same list and table
but loads `GET /api/admin/clients`. It adds a status filter (All / Active /
Deactivated; All sends no `status`), an Assigned agent column showing the
`assignedAgentId` the API returns, and a status badge per row. Paging uses the
response's `page`, `pageSize` and `totalItems`, and changing the filter returns to
page 1. New Client and onboarding review are hidden. Opening a row shows the profile
with no Edit, Deactivate or account actions; Admins see its accounts read-only.
The app has no URL routes, so the Admin list is chosen by role rather than by a
separate route.

### Deactivating a client

There is no client delete. Deactivate (Agents, Active clients only) opens
`ReasonDialog.tsx`, which explains that the client leaves the active list but is
kept for records, and requires a reason of up to 500 characters with a live count.
Confirm stays disabled until a reason is entered and while the request is in flight.
On success the profile reloads, showing the Deactivated badge and the reason, and
Edit and Deactivate are hidden. API messages for 400/409 stay inside the dialog.
Visibility rules and dialog error handling live in `src/client-actions.js`.

### Manual client creation

Manual entry and AI-assisted onboarding are separate processes (IDT-138). The manual
form's document goes to client-service with the client (`POST /api/clients`) and is
stored for the record only: it is never sent to the extraction Lambda.

`NewClientForm.tsx` groups personal, contact/address, employment/income and identity
fields. Full name is required; split names remain optional. Passport nationality
and employed/self-employed occupation and employer are conditionally required.
Document upload is optional: no file saves a Pending client without calling S3.
With a reviewed file the client is Verified. Expiry appears only when a file is
selected and is required for passports. Files are JPEG, PNG or PDF up to 5 MiB. The backend independently validates
every field and derives the Agent identity, file metadata and storage address.

`src/api/clients.js` builds FormData with `payload` JSON and an optional `document` file.
`authenticatedUpload` in `src/api/users.js` uses the current in-memory token and
refresh/session checks. The existing JSON `request()` helper remains unchanged.

`src/api/client-creation.js` saves only a request fingerprint and submission UUID
in tab session storage, scoped to the Agent. It never saves form values, file
contents/names or tokens. An uncertain response retains that key for an exact
retry. Changing the details/file is blocked while that submission is unresolved;
the Agent can explicitly clear its reference after checking the client list.
Reloading requires re-entering the original details and selecting the same file, if one was attached.
Closing the tab loses the retry reference; check the list before starting again.
Definitive validation/duplicate errors allow corrections, and confirmed success
clears the retry record. The button is disabled while submitting.

Only creation with an attached file requires the backend's `CLIENT_DOCUMENTS_BUCKET` and AWS permissions;
see `../client-service/README.md`. Without them, the form displays the storage
error and does not claim that the client was created. No AWS secrets belong in
frontend environment variables.

The synthetic screen fixture also provides `creation error`, `validation error`
and `lost create response` scenarios. For the latter, submit with or without a specimen document,
then retry: the request trace should show the same submission key twice and the
screen should open one created client. Fixture data is in memory and resets on
page reload; it does not prove real Cognito/S3 connectivity.

## Automated onboarding (Feature 6)

`src/AutomatedOnboarding.tsx` follows manual entry (`NewClientForm`): the same page
layout, `ClientFields` sections, labels, Singapore defaults, review checkbox and
buttons, so both creation paths ask for exactly the same fields. `+ New Client`
asks for the method first; **AI-assisted** opens this flow. The client list's
**Onboarding Jobs** box lists jobs in progress, with **Review** for each job whose
extraction finished. On a low-confidence result the review step still offers
**Retry with another photo** or **Enter manually instead** (which keeps the uploaded
document on the job).

- Start: contact/address and employment/income details are sent as the job's
  `manualFields`, then the file is PUT straight to S3 with the presigned URL. The
  identity fields are left out here because the document provides them.
- Processing: polls `GET /api/onboarding/jobs/{jobId}` every 3 s. Going back keeps
  the job; it waits under Onboarding Jobs and on the dashboard's Pending Verification.
- Review: all `ClientFields`, filled from the job's `draft`, with each extracted
  field's confidence as its hint and low-confidence fields listed first. Create
  client sends every field to `POST /api/onboarding/jobs/{jobId}/confirm`; a
  rejection keeps the job and highlights the fields client-service named. Discard
  requires a reason.

`ClientFields` gained two optional props for this: `hints` (replaces a field's hint)
and skipping a section whose fields are all omitted. Existing forms are unchanged.

For isolated browser checks with Vite running, open
`/tests/onboarding-screen.html?scenario=capture` (also `processing`, `review`,
`manual-review`, `rejected`, `list`). It uses synthetic fixtures and makes no
backend/AWS calls.
