# User service: setup and code guide

Prepared for the repository at:

`/Users/darrenpeck/Documents/school/Y3S1/CS301 IT Solution Architecture/Project/repo`

<<<<<<< HEAD
Updated 10 October 2026, Singapore time. Local PostgreSQL and the development Cognito
pool are configured. Sign-in, callback, refresh/logout, Admin Management and Agent Management
use the API. My Profile and the real Audit Trail UI remain later work.

Authentication auditing and database protection have now been implemented and applied locally.
See [authentication audit semantics and replay](AUTH-AUDIT.md) and the
[database setup/upgrade guide](../infrastructure/sql/README.md). The runtime database credential
cannot migrate or modify audit history. Migration credentials live separately in ignored
`.env.migrations`; never load that file into the API process.
=======
**The JavaScript handoff has been installed in this repository.** File transfer is complete. The file map below explains where each part lives. Continue with dependency verification and local database/Cognito configuration; you do not need to copy the source files again.

All application and Lambda code in this handoff is JavaScript. CloudFormation/Docker Compose templates remain YAML, database migrations remain SQL, and the local database initializer remains a shell script.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

## Read the code in this order

1. `src/server.js`: starts the service and background jobs.
2. `src/app.js`: connects URL routes, authentication and handlers.
3. `src/users.js`: user-management rules and database changes.
4. `src/auth.js` and `src/cognito.js`: OAuth, password flows and Cognito calls.
5. `migrations/001_users.sql`: tables and database safeguards.
6. `../infrastructure/cognito.yaml`: AWS identity infrastructure.

<<<<<<< HEAD
=======
Installation verification: all 30 handoff files matched their source hashes; dependencies installed; 47 shared tests and 14 user-service tests passed; the existing frontend production build passed. Database migrations and AWS deployment have not been run.

## Findings before installation

- `user-service/src/server.js` is an Express skeleton. Its package already imports `@crm/shared`.
- `shared/` already provides Cognito JWT verification, PostgreSQL connections, transactional auditing, CORS, standard errors, tracing and logging. The original 45 tests passed.
- `infrastructure/` currently contains only `frontend.yaml`. There is no local database configuration, user-service migration, or Cognito template in this checkout.
- The React frontend keeps mock users in `store.tsx`. Its IDs and lower-case roles differ from the backend contract. This handoff adds an adapter without replacing that store.
- Your PDF explicitly includes Cognito on pages 2, 18 and 84. Page 84 assigns the shared pool to the infrastructure owner. Use one team pool, with the template under `/infrastructure`; coordinate its ownership to avoid duplicate pools.
- Page 15 lists `passwordHash`, but page 18 assigns credentials to Cognito. This implementation follows the latter: no password hashes, reset codes or MFA secrets are stored in PostgreSQL.

## File placement

Every source file below is already supplied under `files/` with its full content.

| Supplied path under `files/` | Destination relative to `Project/repo/` | Action |
|---|---|---|
| `compose.users.yaml` | `compose.users.yaml` | Add |
| `.dockerignore` | `.dockerignore` | Add; merge if one has since appeared |
| `infrastructure/cognito.yaml` | `infrastructure/cognito.yaml` | Add |
| `infrastructure/cognito-service-client.yaml` | same path | Add; optional per-service M2M stack |
| `infrastructure/sql/init-users-local.sh` | same path | Add; local development only |
| `user-service/package.json` | same path | Replace your current skeleton package |
| `user-service/.env.example` | same path | Add; copy to `.env` locally |
| `user-service/Dockerfile` | same path | Add |
| `user-service/migrations/001_users.sql` | same path | Add |
| `user-service/src/server.js` | same path | Replace your current skeleton |
| Other `user-service/src/*.js` | same paths | Add |
| `user-service/scripts/*.js` | same paths | Add |
| `user-service/tests/*.test.js` | same paths | Add |
| `shared/auth/index.js` | same path | Review and replace this file only |
| `shared/tests/auth-revocation.test.js` | same path | Add |
| `frontend/src/api/users.js` | same path | Add; wire pages/store to it separately |
| `certs/README.md` | same path | Add |

The root `package.json` already discovers `*-service` workspaces; no root manifest replacement is needed. Run `npm install` yourself after copying the files to update the lockfile. The pre-installation files, including your uncommitted lockfile and user-service skeleton, were backed up before replacement. Dependencies may update the lockfile after installation.

>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
## Design and scope decisions

1. **Local PostgreSQL, real Cognito.** You can develop without Aurora, VPCs, NAT Gateways, ECS or an ALB. Cognito is still needed for actual OAuth/MFA integration testing. Unit tests use test doubles and need neither AWS nor PostgreSQL. There is no runtime authentication bypass.
2. **Identity.** `user_id` is Cognito's `sub`, as required by your shared library. `role` is `Admin` or `Agent`; Root Admin is an Admin with `is_root_admin=true` and membership of Cognito's `RootAdmin` group.
<<<<<<< HEAD
3. **Authority.** Root Admin creates/manages/lists Admins. An Admin creates Agents and can list/read all Agents. Only the creating Admin can edit or disable an Agent; `created_by` still defines write authority. Root Admin can also list/read Agents using `role=Agent`. Everyone can read/update their own profile. No one can disable Root Admin, delete users, or assign themselves a role/status. The user-requested 10 October visibility rule supersedes the original screenshot’s manager-only Agent listing; Agent creation and mutation authority are unchanged.
=======
3. **Authority.** Root Admin creates/manages/lists Admins. An Admin creates/manages/lists only Agents whose `created_by` is that Admin. Everyone can read/update their own profile. No one can disable Root Admin, delete users, or assign themselves a role/status. Root is deliberately not given additional Agent-management powers that the supplied stories do not specify.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
4. **Editable profile fields.** This version permits `firstName` and `lastName`. Login email, role, manager and root flag are fixed after creation. Email changes require a separate verified-email workflow; this is not silently simulated with a database-only update. This restriction is an implementation choice to review with the team if they intend email changes or promotions in IDT-53.
5. **Creation and retries.** A transaction reserves a durable `identity_job`. Cognito gets a deterministic username. If Cognito succeeds but the database transaction fails, a retry recovers the same identity instead of creating another. The user record and creation audit commit together. Pending identities cannot use CRM APIs because they have no active database record. Normal creation returns 201; an interrupted operation returns 202 with a job status URL. Keep the same `Idempotency-Key` when retrying one submission.
6. **Disable and logout.** Database access is blocked first, and durable jobs retry the Cognito disable/global-sign-out operations. User-service checks status on every request. Other services retain the shared library's default cache, so revocation can take up to 30 seconds there. Pass `activeCacheSeconds: 0` to their `authenticate()` calls if immediate revocation is required. Logout is global logout across devices in this version.
7. **Shared-auth change.** Verified JWT `iat` is passed into active checks; cache keys distinguish issuance times; remote checks enforce `tokensValidAfter` and pending identity synchronization. This prevents treating a signed, but locally revoked, access token as usable. All services must adopt this shared change. The existing public exports stay the same.
8. **OAuth and recovery exceptions.** Pre-login, token exchange, refresh, and password recovery cannot require an existing access token. They are explicit public endpoints, with database-backed rate limits. All user-management routes require verified access tokens. This is a necessary clarification of the PDF's blanket “only /health is public” statement.
9. **Reset API contract.** Completion is `PUT /api/auth/reset-password` with `{email, code, newPassword}`. It intentionally replaces the PDF's `/reset-password/{token}` so recovery secrets do not appear in URL logs. Cognito's recovery code lasts one hour; this is not configurable to a 10- or 15-minute window. Confirm that one hour meets the story's “short window”.
<<<<<<< HEAD
10. **Auditing external identity operations.** PostgreSQL cannot atomically commit a Cognito password change. The service records successful local outcomes, while a background CloudTrail importer provides an additional record of identity events, including hosted-login failures. It deduplicates source event IDs and never stores raw request bodies. CloudTrail delivery is delayed and best effort, not a synchronous guarantee. Verify actual failed-password/MFA events from your pool before signing off IDT-55. Missing actors are explicitly recorded as unknown; administrative targets are not mistaken for their actors. The importer depends on `cloudtrail:LookupEvents`, and its 20-minute overlap handles ordinary delayed delivery, not arbitrary outages beyond CloudTrail history retention or extraordinarily late events.
=======
10. **Auditing external identity operations.** PostgreSQL cannot atomically commit a Cognito password change. The service records successful local outcomes, while a background CloudTrail importer provides an additional record of identity events, including hosted-login failures. It deduplicates source event IDs and never stores raw request bodies. CloudTrail delivery is delayed and best effort, not a synchronous guarantee. Verify actual failed-password/MFA events from your pool before signing off IDT-55. Unknown users are recorded as unknown; the service does not invent a user ID. The importer depends on `cloudtrail:LookupEvents`, and its 20-minute overlap handles ordinary delayed delivery, not arbitrary outages beyond CloudTrail history retention or extraordinarily late events.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

## Step 1: Files installed; verify dependencies

From the repo root:

```bash
cd "/Users/darrenpeck/Documents/school/Y3S1/CS301 IT Solution Architecture/Project/repo"
npm install

# user-service/.env has already been created if it was missing.
# Edit its placeholders; do not overwrite any existing configured file.
```

<<<<<<< HEAD
Use Node 22.9 or newer; the optional migration environment-file flag requires it. Keep `.env` out of Git; the existing `.gitignore` already does this.

## Step 2: Start local PostgreSQL

Start Docker Desktop first. For the complete fresh-install and existing-volume paths, follow [the SQL setup guide](../infrastructure/sql/README.md). The current local volume is already upgraded; do not recreate it.
=======
Use Node 22 or newer. Your installed Node 23 supports the syntax used here. Keep `.env` out of Git; the existing `.gitignore` already does this.

## Step 2: Start local PostgreSQL

Start Docker Desktop first. At inspection time Docker's daemon was not running.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

Choose local-only passwords in your shell. These examples deliberately prompt instead of putting passwords into command history:

```bash
read -s 'LOCAL_POSTGRES_ADMIN_PASSWORD?Local PostgreSQL admin password: '
export LOCAL_POSTGRES_ADMIN_PASSWORD
read -s 'USERS_DB_PASSWORD?Local users_svc password: '
export USERS_DB_PASSWORD
<<<<<<< HEAD
read -s 'USERS_MIGRATION_DB_PASSWORD?Local migration password: '
export USERS_MIGRATION_DB_PASSWORD
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
docker compose -f compose.users.yaml up -d postgres
docker compose -f compose.users.yaml ps
```

<<<<<<< HEAD
The `read` syntax above is for your zsh shell. PostgreSQL listens on **127.0.0.1:5433**, avoiding a common collision with another local database on 5432. The named volume persists data. The SQL initializer creates `users_owner`, `users_migrator`, `users_svc` and the owner-controlled `users` schema. It is a first-install local entrypoint; the shared ownership setup is also used before Aurora migrations.
=======
The `read` syntax above is for your zsh shell. PostgreSQL listens on **127.0.0.1:5433**, avoiding a common collision with another local database on 5432. The named volume persists data. The local init script creates `users_svc` and its own `users` schema. It is not an Aurora setup script.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

Put the same `USERS_DB_PASSWORD` in the `DB_SECRET_JSON` value in `user-service/.env`. These local secret variables follow the existing `shared/config` development mechanism. For AWS, use Secrets Manager instead.

Changing shell passwords later does not change passwords inside an already-initialized database volume. Use SQL to change them; do not delete a volume containing work merely to change credentials.

<<<<<<< HEAD
Store the separate `users_migrator` credential in ignored `.env.migrations` as described in the SQL guide. Run the migration:
=======
Run the migration:
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

```bash
npm run migrate --workspace user-service
```

<<<<<<< HEAD
The administrator runs `setup-users.sql` (included by shared setup for fresh Aurora installs). The migration runner requires `users_migrator`, assumes the non-login `users_owner`, and uses an advisory lock and transactional migration history. Migration 002 upgrades applied-001 databases without rerunning 001 or removing records. The SQL guide also covers adoption of the older shared audit table.
=======
Migration files own tables; the infrastructure/DB owner owns the schema and database account. For Aurora, they create the `users` schema and appropriate grants once, then these same migration files create the tables. The migration runner uses an advisory lock and records applied filenames.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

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

Leave `WORKER_ENABLED=true`. It runs the recoverable identity jobs. Leave `CLOUDTRAIL_AUDIT_ENABLED=true` for authentication audit collection. If temporarily disabling the importer locally because your profile lacks CloudTrail permission, hosted-login failure auditing is not complete.

## API contract

| Method and path | Caller / body | Result |
|---|---|---|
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
| `GET /api/users?page=1&pageSize=20&role=Agent&status=Active` | Root/Admin | Scoped, paginated list |
| `GET /api/users/{userId}` | Self/authorized manager | User profile |
| Same GET with internal service token | Allowed client + `crm/internal` scope | Minimal status/revocation fields only |
| `PUT /api/users/{userId}` | Self/authorized manager; name fields only | Updated profile and per-field audit |
| `PUT /api/users/{userId}/disable` | Authorized manager; `{reason}` | Disabled user; reason retained |

Missing/invalid access token: 401. Valid caller with wrong role: 403. Out-of-scope user: 404. Invalid fields: 400. Duplicate email: 409. A service token is not accepted for general user management. All errors use the existing shared error format.

<<<<<<< HEAD
## Frontend integration status
=======
## Step 6: Wire the existing frontend
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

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

<<<<<<< HEAD
Sign-in, callbacks, session handling and the dedicated Admin/Agent Management pages now use this adapter. My Profile, Audit Trail and remaining prototype controls still need integration; see the Feature 1 review.
=======
The adapter is included, but this handoff does not rewrite the existing React pages/store. That is an explicit integration step for you; copying backend files alone will not change the mock frontend.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

## Other services and deployment

When another service needs `/api/users/{id}`, deploy `infrastructure/cognito-service-client.yaml` **after** the shared Cognito stack, once per calling service. Pass its `UserPoolId` and `ServiceName`. Each stack creates a confidential client and its own Secrets Manager secret. A CloudFormation custom resource copies the generated client secret into Secrets Manager without returning it as an output.

Put each allowed client ID in user-service's `COGNITO_SERVICE_CLIENT_IDS`. For the calling service, configure its own `COGNITO_SERVICE_CLIENT_IDS`, `SERVICE_CLIENT_SECRET_ARN`, `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE=crm/internal`, and `USER_SERVICE_URL`. Grant its task role access only to its own secret. Adopt the shared-auth replacement in all service images. M2M configuration is unnecessary for the initial browser-to-user-service test.

For ECS/Aurora later:

- The infrastructure owner supplies networking, database/schema credentials, cluster, ALB and task/execution roles through the team's existing CloudFormation design. This handoff does not create those shared stacks.
- Attach the Cognito policy output to the user-service task role. Add narrowly scoped Secrets Manager/KMS access for its DB credential.
- Use `DB_SSL=true` and `DB_SSL_CA=/app/certs/global-bundle.pem`; fetch the public CA bundle from the URL in `certs/README.md` before the image build.
- Build from the **repo root** with `docker build -f user-service/Dockerfile -t user-service .` after updating the lockfile. Both shared and service code are included.
- Set `HOST=0.0.0.0`, `PORT=3001`, real Secrets Manager references, production URLs and `NODE_ENV=production` in the task definition. Do not use the local plaintext password variables in AWS.
- The API does not trust forwarded IP headers by default. Behind an ALB, public auth rate limits may be shared by requests coming through that proxy. Configure a narrowly trusted proxy topology or edge rate limits in the deployment before broader use; do not blindly trust arbitrary `X-Forwarded-For` values.
- Put the ECS service/task definition and ALB routing in `/infrastructure`, as your PM requires. No console-created runtime resources are necessary.

## Verification status and acceptance checks

<<<<<<< HEAD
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
=======
Completed here in an isolated staging copy:

- Original 45 shared tests passed.
- 16 additional tests passed, including HTTP authorization boundaries, role/ownership policy, revocation/caching, failure audit redaction, OAuth parameters and job retry behavior. **61 total checks passed.**
- All 20 standalone JavaScript files and the embedded JavaScript Lambda passed syntax checks.
- The frontend adapter was converted from TypeScript to JavaScript with the same runtime behavior. The embedded credential-sync Lambda was also converted from Python to JavaScript; mocked checks cover create/update/delete and failure responses.
- All three YAML files parsed successfully. This is syntax validation, not AWS CloudFormation deployment validation.

Not verified here: actual PostgreSQL migrations/constraints/queries, Docker image build, AWS SDK integration, CloudFormation deployment, real invitations/MFA/reset, and actual CloudTrail event shapes. Docker's daemon was stopped; no AWS resources were deployed. The tests use fake identity/database responses except for the real HTTP middleware path. Treat this as a reviewed implementation handoff requiring the integration checks below, not a claim that the eight stories are accepted.

After copying, verify against local PostgreSQL plus the development Cognito pool:

1. Bootstrap Root, complete invitation/password change/TOTP setup, and log in through the callback.
2. Root creates Admin; Admin attempts Admin creation and receives 403; Agent cannot create accounts.
3. Admin A creates Agent A. Admin B cannot read, edit or disable Agent A, and cannot see them in a list.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
4. Duplicate email (including case variations) is rejected. Reusing a creation key cannot create another identity.
5. Name updates produce before/after audit rows in the same transaction. Own role/status updates fail.
6. Missing disable reason fails; disabling Root fails; disabling an owned Agent retains the user and rejects their existing token. Check the other services' 30-second cache behavior.
7. Password change/reset succeeds without any password/code/token in SQL audit rows or application logs. Reuse and expiry of reset codes fail. Test logout against an already-issued token.
8. Generate a failed password attempt and failed TOTP attempt in hosted login. Confirm the source CloudTrail event and its imported `users.audit_log` row. Verify eventual success and recovery events too. The importer polls every minute and leaves a five-minute delivery buffer.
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
