# User service: setup and code guide

Prepared for the repository at:

`/Users/darrenpeck/Documents/school/Y3S1/CS301 IT Solution Architecture/Project/repo`

Updated 10 October 2026, Singapore time. Local PostgreSQL and the development Cognito
pool are configured. Sign-in, callback, refresh/logout, Admin Management, Agent Management
and Audit Trail use the API. My Profile now supports own-name and password changes;
see [profile/recovery acceptance](PROFILE-RECOVERY-ACCEPTANCE.md) for completed checks and pending live evidence.

Authentication auditing and database protection have now been implemented and applied locally.
See [authentication audit semantics and replay](AUTH-AUDIT.md) and the
[database setup/upgrade guide](../infrastructure/sql/README.md). Confirmed hosted recovery uses the separate [post-confirmation queue pipeline](RECOVERY-AUDIT.md), requiring migration 003, its CloudFormation stack, the pool trigger and `RECOVERY_AUDIT_QUEUE_URL`. The runtime database credential
cannot migrate or modify audit history. Local runtime and migration credentials live in the
same ignored `.env`, under separate `DB_SECRET_*` and `MIGRATION_DB_SECRET_*` variables.
In deployment, only the migration job receives migration credentials.

## Read the code in this order

See [Aurora auto-pause](AURORA-AUTO-PAUSE.md) for queue-driven background work,
maintenance frequency, connection deadlines and deployment verification.

1. `src/server.js`: starts the service and background jobs.
2. `src/app.js`: connects URL routes, authentication and handlers.
3. `src/users.js`: user-management rules and database changes.
4. `src/auth.js` and `src/cognito.js`: OAuth, password flows and Cognito calls.
5. `migrations/001_users.sql`: tables and database safeguards.
6. `../infrastructure/cognito.yaml`: AWS identity infrastructure.

## Design and scope decisions

**Confirmed requirement, 10 October 2026:** Darren confirmed the team's clarification that account removal means **disable**, retaining the account and its audit history. This resolves the brief's wording about deleting ordinary Admins. The existing disable-only implementation satisfies that decision; no hard-delete endpoint is required. Root Admin cannot be disabled or deleted.

1. **Local PostgreSQL, real Cognito.** You can develop without Aurora, VPCs, NAT Gateways, ECS or an ALB. Cognito is still needed for actual OAuth/MFA integration testing. Unit tests use test doubles and need neither AWS nor PostgreSQL. There is no runtime authentication bypass.
2. **Identity.** `user_id` is Cognito's `sub`, as required by your shared library. `role` is `Admin` or `Agent`; Root Admin is an Admin with `is_root_admin=true` and membership of Cognito's `RootAdmin` group.
3. **Authority.** Root Admin creates/manages/lists Admins. An Admin creates Agents and can list/read all Agents. Only the creating Admin can edit or disable an Agent; `created_by` still defines write authority. Root Admin can also list/read Agents using `role=Agent`. Everyone can read/update their own profile. No one can disable Root Admin, delete users, or assign themselves a role/status. The user-requested 10 October visibility rule supersedes the original screenshot’s manager-only Agent listing; Agent creation and mutation authority are unchanged.
4. **Editable profile fields.** This version permits `firstName` and `lastName`. Login email, role, manager and root flag are fixed after creation. Email changes require a separate verified-email workflow; this is not silently simulated with a database-only update. This restriction is an implementation choice to review with the team if they intend email changes or promotions in IDT-53.
5. **Creation and retries.** A transaction reserves a durable `identity_job`. Cognito gets a deterministic username. If Cognito succeeds but the database transaction fails, a retry recovers the same identity instead of creating another. The user record and creation audit commit together. Pending identities cannot use CRM APIs because they have no active database record. Normal creation returns 201; an interrupted operation returns 202 with a job status URL. Keep the same `Idempotency-Key` when retrying one submission.
6. **Disable and logout.** Database access is blocked first, and durable jobs retry the Cognito disable/global-sign-out operations. User-service checks status on every request. Other services retain the shared library's default cache, so revocation can take up to 30 seconds there. Pass `activeCacheSeconds: 0` to their `authenticate()` calls if immediate revocation is required. Logout is global logout across devices in this version.
7. **Shared-auth change.** Verified JWT `iat` is passed into active checks; cache keys distinguish issuance times; remote checks enforce `tokensValidAfter` and pending identity synchronization. This prevents treating a signed, but locally revoked, access token as usable. All services must adopt this shared change. The existing public exports stay the same.
8. **OAuth and recovery exceptions.** Pre-login, token exchange, refresh, and password recovery cannot require an existing access token. They are explicit public endpoints, with database-backed rate limits. All user-management routes require verified access tokens. This is a necessary clarification of the PDF's blanket “only /health is public” statement.
9. **Reset API contract.** Completion is `PUT /api/auth/reset-password` with `{email, code, newPassword}`. It intentionally replaces the PDF's `/reset-password/{token}` so recovery secrets do not appear in URL logs. Cognito's recovery code lasts one hour; this is not configurable to a 10- or 15-minute window. Confirm that one hour meets the story's “short window”.
10. **Auditing external identity operations.** PostgreSQL cannot atomically commit a Cognito password change. The service records successful local outcomes, while a background CloudTrail importer provides an additional record of identity events, including hosted-login failures. It deduplicates source event IDs and never stores raw request bodies. CloudTrail delivery is delayed and best effort, not a synchronous guarantee. Verify actual failed-password/MFA events from your pool before signing off IDT-55. Missing actors are explicitly recorded as unknown; administrative targets are not mistaken for their actors. The importer depends on `cloudtrail:LookupEvents`, and its 20-minute overlap handles ordinary delayed delivery, not arbitrary outages beyond CloudTrail history retention or extraordinarily late events.

## Step 1: Files installed; verify dependencies

From the repo root:

```bash
cd "/Users/darrenpeck/Documents/school/Y3S1/CS301 IT Solution Architecture/Project/repo"
npm install

# user-service/.env has already been created if it was missing.
# Edit its placeholders; do not overwrite any existing configured file.
```

Use Node 22 or newer. Keep `.env` out of Git; the existing `.gitignore` already does this.

## Step 2: Start local PostgreSQL

Start Docker Desktop first. For the complete fresh-install and existing-volume paths, follow [the SQL setup guide](../infrastructure/sql/README.md). The current local volume is already upgraded; do not recreate it.

Choose local-only passwords in your shell. These examples deliberately prompt instead of putting passwords into command history:

```bash
read -s 'LOCAL_POSTGRES_ADMIN_PASSWORD?Local PostgreSQL admin password: '
export LOCAL_POSTGRES_ADMIN_PASSWORD
read -s 'USERS_DB_PASSWORD?Local users_svc password: '
export USERS_DB_PASSWORD
read -s 'USERS_MIGRATION_DB_PASSWORD?Local migration password: '
export USERS_MIGRATION_DB_PASSWORD
docker compose -f compose.users.yaml up -d postgres
docker compose -f compose.users.yaml ps
```

The `read` syntax above is for your zsh shell. PostgreSQL listens on **127.0.0.1:5433**, avoiding a common collision with another local database on 5432. The named volume persists data. The SQL initializer creates `users_owner`, `users_migrator`, `users_svc` and the owner-controlled `users` schema. It is a first-install local entrypoint; the shared ownership setup is also used before Aurora migrations.

Put the same `USERS_DB_PASSWORD` in the `DB_SECRET_JSON` value in `user-service/.env`. These local secret variables follow the existing `shared/config` development mechanism. For AWS, use Secrets Manager instead.

Changing shell passwords later does not change passwords inside an already-initialized database volume. Use SQL to change them; do not delete a volume containing work merely to change credentials.

Store the separate `users_migrator` credential in the same ignored `.env`, using `MIGRATION_DB_SECRET_ARN` and `MIGRATION_DB_SECRET_JSON` as described in the SQL guide. Run the migration:

```bash
npm run migrate --workspace user-service
```

The administrator runs `setup-users.sql` (included by shared setup for fresh Aurora installs). The migration runner requires `users_migrator`, assumes the non-login `users_owner`, and uses an advisory lock and transactional migration history. Migration 002 upgrades applied-001 databases without rerunning 001 or removing records. The SQL guide also covers adoption of the older shared audit table.

## Step 3: Create the shared Cognito stack through CloudFormation

**Deployed on 9 October 2026:** `crm-cognito-dev` is `CREATE_COMPLETE`. Connection settings are already in `user-service/.env`. See [the deployment record](../infrastructure/cognito-deployment.md) for verified values and the exact update command. The current account cannot create IAM policies; use `CreateTaskPolicy=false` with the `cs301` profile. The infrastructure owner can enable the policy later.

Use an existing authorized AWS CLI profile. Do not place AWS access keys in `.env`, source code or the frontend. The template optionally creates an IAM managed policy (`CreateTaskPolicy=true`), which requires IAM permissions; the PDF says the general `ProjectDevelopers` group lacks IAM-management permissions. The infrastructure owner may need to run this command.

Choose a region-unique domain prefix without the reserved words `aws`, `amazon` or `cognito`. Replace the example prefix below:

```bash
aws cloudformation deploy \
  --region ap-southeast-1 \
  --template-file infrastructure/cognito.yaml \
  --stack-name crm-cognito-dev \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides Environment=dev DomainPrefix=crm-g3t1-dev-351854075744 CreateTaskPolicy=false

aws cloudformation describe-stacks \
  --region ap-southeast-1 \
  --stack-name crm-cognito-dev \
  --query 'Stacks[0].Outputs' \
  --output table
```

This creates a Cognito user pool, web app client, classic hosted-login domain, three groups, the internal API scope, and, when `CreateTaskPolicy=true`, a policy for the user-service task role. Required MFA uses an authenticator app (TOTP); there is no SMS setup. Access tokens last 15 minutes. Self-sign-up is disabled. The public web client has no client secret. The template has no VPC dependency, so it can be deployed without Aurora or networking stacks.

Copy outputs into `user-service/.env`:

- `UserPoolId` → `COGNITO_USER_POOL_ID`
- `WebClientId` → `COGNITO_CLIENT_ID`
- `CognitoDomain` → `COGNITO_DOMAIN`

Set `AWS_PROFILE` in `.env` if you use a named profile. This must be a profile authorized to provision users, change groups, disable users, globally sign out users, and read CloudTrail event history. The template's policy is intended for the future ECS **task role**, not its execution role; local development uses your authorized profile instead.

Keep the callback and logout URLs equal to the template values. When deploying the frontend, update those parameters through CloudFormation and update the matching environment variables. This template configures one callback/logout pair; extend the lists in the template if the team deliberately uses one pool with multiple frontend origins.

Deleting this stack deletes its identities; it is not a disposable networking stack. Plan identity/data persistence before deleting it.

## Step 4: Bootstrap the one Root Admin

Use a real email address you control:

```bash
npm run bootstrap --workspace user-service -- \
  'your-email@example.com' 'Darren' 'Peck'
```

The script creates the identity, assigns `RootAdmin`, and stores Cognito's `sub` with a bootstrap audit record. It never accepts a root flag from a public API. If interrupted, rerun it with the same details. A database constraint permits only one root user.

Cognito emails the temporary password. On first login, change it and enroll an authenticator app. The temporary invitation lasts seven days. If an invitation expires, an authorized operator must reissue it using Cognito's `AdminCreateUser` RESEND operation against the existing `cognito_username`, with an audit record; this handoff does not expose an invitation-resend UI.

## Step 5: Start and test the API

```bash
npm run dev --workspace user-service
```

In another terminal:

```bash
curl -i http://localhost:3001/health
curl -i http://localhost:3001/api/users
npm test --workspace @crm/shared
npm test --workspace user-service
```

Expect 200 with `{"status":"ok"}` for health and 401 for unauthenticated users. Health is a process check, as specified; it is not proof that Cognito or audit import is healthy.

Leave `WORKER_ENABLED=true`. It runs recoverable identity jobs and the event/maintenance queues; see [Aurora auto-pause](AURORA-AUTO-PAUSE.md). Leave `CLOUDTRAIL_AUDIT_ENABLED=true` for authentication audit collection. If temporarily disabling the importer locally because your profile lacks CloudTrail permission, hosted-login failure auditing is not complete.

## API contract

| Method and path | Caller / body | Result |
|---|---|---|
| `GET /api/users/audit-logs` | Root/Admin; optional filters described below | Service audit records with page-number pagination and matching totals |
| `POST /api/auth/login` | Public; `{state, codeChallenge}` | Cognito authorization URL |
| `POST /api/auth/token` | Public; `{code, codeVerifier}` | Verified session and profile after OAuth callback |
| `POST /api/auth/refresh` | Public; `{refreshToken}` | Refreshed session if still authorized |
| `POST /api/auth/logout` | Signed-in user | Revokes CRM sessions; returns Cognito logout URL |
| `POST /api/auth/reset-password` | Public; `{email}` | Generic recovery response |
| `PUT /api/auth/reset-password` | Public; `{email, code, newPassword}` | Recovery completion |
| `GET /api/users/me` | Signed-in user | Own profile |
| `PUT /api/users/me` | Signed-in user; `{firstName?, lastName?}` | Updated profile |
| `PUT /api/users/me/password` | Signed-in user; `{currentPassword, newPassword}` | Change password; sign in again |
| `POST /api/users` | Root/Admin; `{firstName,lastName,email,role}` and `Idempotency-Key` | 201 user or 202 pending operation |
| `GET /api/users/operations/{jobId}` | The Admin who submitted it | Status and completed user |
| `GET /api/users?page=1&pageSize=20&role=Agent&status=Active&search=tan` | Root/Admin | Scoped, paginated list. `search` is optional (up to 100 characters) and matches part of the name or email, ignoring case |
| `GET /api/users/{userId}` | Self/authorized manager | User profile |
| Same GET with internal service token | Allowed client + `crm/internal` scope | Minimal status/revocation fields only |
| `PUT /api/users/{userId}` | Self/authorized manager; name fields only | Updated profile and per-field audit |
| `PUT /api/users/{userId}/disable` | Authorized manager; `{reason}` | Disabled user; reason retained |

Missing/invalid access token: 401. Valid caller with wrong role: 403. Out-of-scope user: 404. Invalid fields: 400. Duplicate email: 409. A service token is not accepted for general user management. All errors use the existing shared error format.

## Frontend integration status

Add to `frontend/.env`:

```dotenv
VITE_API_URL=http://localhost:3001
```

Your existing React project is TypeScript, while this adapter is now plain JavaScript. The installation has added `"allowJs": true` and `"checkJs": false` inside `compilerOptions` in `frontend/tsconfig.json`, preserving its other settings. This allows the existing project to import the JavaScript adapter; no frontend-wide conversion is required.

The supplied `frontend/src/api/users.js` owns OAuth PKCE/state handling, session calls and user API calls. Its exports are meant to replace the mock operations in `store.tsx`:

- Existing login button → `login()` to navigate to Cognito.
- Add a frontend route for `/auth/callback` → call `finishLogin()` once, use `toExistingUi(user)` if retaining the current UI types, then navigate to the dashboard. In React development Strict Mode, guard the callback so an effect does not exchange the same code twice.
- User table → `listUsers()`; use its `items`, `page`, `pageSize`, `totalItems`.
- Create form → `createUser(input, crypto.randomUUID())`. Keep that key for retries. If it returns a pending job, poll `operation(jobId)` with a reasonable delay until complete; do not display the user as created before completion.
- Edit form → `updateUser()` with first/last name only. Disable form → `disableUser(id, reason)`.
- Password screens → corresponding adapter methods; clear form values immediately afterward.
- Logout → `logout()`, including its redirect to clear Cognito's hosted-login cookie.

Tokens stay in memory. A full page reload starts a new login; Cognito's existing session may make this quick. Call `refreshSession()` before access-token expiry for a long-lived open tab, or handle expiry by sending the user through login again. Do not fall back to the old mock login when API authentication fails.

Sign-in, callbacks, session handling, the dedicated Admin/Agent Management pages, My Profile and Audit Trail now use this adapter. My Profile edits first/last name and changes passwords through the existing authenticated endpoints. Successful password changes return a fixed Cognito logout URL; the frontend clears its tokens and hosted session before reauthentication. The older Agent overview is read-only.

## Authorized audit viewing

`GET /api/users/audit-actors?ids=<comma-separated UUIDs>` resolves up to 100 actor IDs for the Audit Trail. It uses the same Admin/Root Admin authorization as audit reads and returns only `{items: [{userId, name, role}]}` across management scopes, including disabled users.

`GET /api/users/audit-logs` uses the shared `listAuditLogs()` handler after `requireRole('Admin')`, before `/api/users/:userId`. It is protected by the same token, active-status and revocation checks as user management. Admin and Root Admin have identical visibility across the current service's audit rows. Agents and service tokens receive 403; missing tokens receive 401. The endpoint is not added to `serviceRoutes`. The legacy `/api/user-audit` route and its service-specific handler have been removed. There are no audit update/delete routes.

Optional query parameters: `page` (default 1), `pageSize` (1–100; default 20), `crudAction` (Create/Read/Update/Delete), `agentId`, `entityId` (exact strings up to 255 characters, including system identifiers), `attributeName` (exact match), `from` and `to` (inclusive UTC timestamps), and `includeAuditReads` (`true` or `false`; default false). Combined filters use AND. Invalid inputs return field-specific 400 `VALIDATION_FAILED` errors. Rows are sorted by `date_time DESC, log_id DESC`. Responses contain `items`, `page`, `pageSize` and `totalItems` across all matching rows. New matching entries can shift records between pages.

Each item exposes `logId`, `crudAction`, `dateTime` (ISO UTC with a Z suffix), `agentId`, `entityId`, `attributeName`, `beforeValue` and `afterValue`. Stored before/after values are returned unchanged. No authentication result is inferred from the CRUD action. Successful authorized reads, including zero matches, append exactly one `Read` row after fetching results and before responding. Its actor is the requesting user, its entity is the supplied entity filter or `audit_log`, and its details contain `{resource: 'audit_log', filters, resultCount}` with the current-page count and no returned row data. Requests returning 400/401/403 do not create this entry. Rows whose entity is `audit_log` are hidden by default and included with `includeAuditReads=true`; entity-specific read entries remain visible.

No new migration or grants are required after migration 002: the runtime already has the necessary SELECT and audit INSERT privileges. Run `npm run test:integration:audit --workspace=@crm/shared` from the repo root to verify the shared handler against a temporary local Postgres cluster. PostgreSQL binaries must be on PATH (or supplied through `PG_BIN`). The suite uses its own database, rolls back fixtures and generated audit rows, and stops and removes the cluster after testing.

## Other services and deployment

When another service needs `/api/users/{id}`, deploy `infrastructure/cognito-service-client.yaml` **after** the shared Cognito stack, once per calling service. Pass its `UserPoolId` and `ServiceName`. Each stack creates a confidential client and its own Secrets Manager secret. A CloudFormation custom resource copies the generated client secret into Secrets Manager without returning it as an output.

Put each allowed client ID in user-service's `COGNITO_SERVICE_CLIENT_IDS`. For the calling service, configure its own `COGNITO_SERVICE_CLIENT_IDS`, `SERVICE_CLIENT_SECRET_ARN`, `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE=crm/internal`, and `USER_SERVICE_URL`. Grant its task role access only to its own secret. Adopt the shared-auth replacement in all service images. M2M configuration is unnecessary for the initial browser-to-user-service test.

For ECS/Aurora, follow the [deployment guide](../infrastructure/services/README.md).
The new `infrastructure/services/user-service.yaml` imports the shared compute,
database and security exports and runs two instances on port **3000** (local `.env`
can retain port 3001). It declares verified database TLS, Cognito configuration,
bounded task permissions, CloudTrail auditing and JSON logging. Optional recovery
queue imports preserve confirmed hosted-reset auditing when that stack is enabled.

The deployment helper builds committed source using a full Git SHA tag, downloads
the public RDS CA bundle, discovers the hosts' architecture and ALB subnet CIDRs,
and checks shared routing/redirect prerequisites before deploying. `TRUST_PROXY_CIDRS`
trusts only those ALB subnets; leave it empty locally. No target group, listener
rule, ECR repository or database ingress rule is created by the service stack.

## Verification status and acceptance checks

Current verification for authentication/database changes: 100 automated tests passed
(including the HTTP test with local socket access). Separate PostgreSQL 16 integration tests
passed fresh shared setup, an existing applied-001 upgrade, old shared-audit adoption,
runtime privilege boundaries and transactional importer replay. The Docker SQL first-install
path also passed. Local migration 002 preserved all pre-upgrade records, and a bounded replay
inserted 82 missing source events; repeating it inserted zero. API health remained 200 and
anonymous user access 401. Full details and limitations are in the linked setup/audit guides.

The development Cognito/frontend stacks were already deployed. This change did not deploy
AWS resources or modify real Aurora. Live interactive password/MFA/recovery acceptance and
the remaining product/deployment work below are still outstanding. Historical source-event
inspection and ingestion do not establish successful recovery or code expiry/reuse.

Continue acceptance against local PostgreSQL plus the development Cognito pool:

1. Bootstrap Root, complete invitation/password change/TOTP setup, and log in through the callback.
2. Root creates Admin; Admin attempts Admin creation and receives 403; Agent cannot create accounts.
3. Admin A creates Agent A. Admin B can list/read Agent A, but cannot edit or disable Agent A. Root Admin can also read Agent A.
4. Duplicate email (including case variations) is rejected. Reusing a creation key cannot create another identity.
5. Name updates produce before/after audit rows in the same transaction. Own role/status updates fail.
6. Missing disable reason fails; disabling Root fails; disabling an owned Agent retains the user and rejects their existing token. Check the other services' 30-second cache behavior.
7. Password change/reset succeeds without any password/code/token in SQL audit rows or application logs. Reuse and expiry of reset codes fail. Test logout against an already-issued token.
8. Generate a failed password attempt and failed TOTP attempt in hosted login. Confirm the source CloudTrail event and its imported `users.audit_log` row. Verify eventual success and recovery events too. The event queue handles delivered observations; shared daily history catch-up leaves a five-minute delivery buffer. Verify both routes using [the Aurora acceptance checks](AURORA-AUTO-PAUSE.md).
9. Force a Cognito permission/network failure after job reservation; confirm the pending job survives restart and does not create duplicate accounts on retry. Check `identity_job.last_error` for pending jobs; an actor disabled before provisioning completes must not have their job silently authorized by another user.
10. Run the shared authentication matrix with real expired, altered, wrong-client and ID tokens; fake-verifier unit tests are not a substitute for that integration check.

No deployment or acceptance item is being marked complete on your behalf.

## References

Project decisions were derived from your supplied screenshots, PM message, `CS301 Documentation.pdf` (especially pages 15–19, 49–58 and 84–86), and the current repository.

AWS API details were checked against these official references:

- [Cognito user pool CloudFormation properties](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool.html)
- [Cognito app client CloudFormation properties](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpoolclient.html)
- [Cognito hosted-login domain version](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpooldomain.html)
- [Password recovery and code lifetime](https://docs.aws.amazon.com/cognito/latest/developerguide/managing-users-passwords.html)
- [Cognito CloudTrail logging](https://docs.aws.amazon.com/cognito/latest/developerguide/logging-using-cloudtrail.html)
- [CloudTrail example events](https://docs.aws.amazon.com/cognito/latest/developerguide/understanding-amazon-cognito-entries.html)

- [AWS Lambda Node.js runtime and included JavaScript SDK](https://docs.aws.amazon.com/lambda/latest/dg/lambda-nodejs.html)
