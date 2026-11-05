# User-service Aurora setup record

Verified on 13 October 2026 (Singapore).

## Target

- AWS account: `351854075744`; region: `ap-southeast-1`.
- Database stack: `crm-database`; cluster: `crm-aurora`.
- Database name: `postgres`; schema: `users`.
- Writer: `crm-aurora.cluster-crcwuko4kdlb.ap-southeast-1.rds.amazonaws.com`.
- Setup access used a temporary private Session Manager tunnel.
- Connection used verified TLS 1.3 and the official RDS CA bundle.

## Temporary access removed — 13 October 2026

After setup and bootstrap, `crm-db-access` was deleted through CloudFormation;
the deletion waiter completed successfully. Aurora was verified `available`
during cleanup. The temporary access template and guide were removed from the
repository. This retired the laptop tunnel access path, not the database,
migrations, user records or database credentials. Future laptop access requires
a separately provisioned private access path; the ECS backend uses its own VPC
network access.

## Applied

The schema and roles already existed, but there were no user-service tables.
The existing runtime secret successfully authenticated before setup; its password
was preserved. The administrator reapplied `sql/setup-users.sql` to establish the
documented ownership and grants.

The CloudFormation stack `crm-users-migrations`, created from
`users-migrations.yaml`, provides a separate generated credential for
`users_migrator`. Its password was assigned to the database role without printing
or saving it in the repository. The application continues to use `crm/db/users`.

- Migration secret: `crm/db/users-migrator`.
- Migration secret ARN: `arn:aws:secretsmanager:ap-southeast-1:351854075744:secret:crm/db/users-migrator-rTRcam`.
- CloudFormation export: `crm-users-migrations-MigrationDbSecretArn`.
- Runtime secret ARN: `arn:aws:secretsmanager:ap-southeast-1:351854075744:secret:crm/db/users-dAiYNN`.

The existing `runMigrations` implementation exported by
`user-service/scripts/migrate.js` ran as `users_migrator`, with a connection
adapter preserving Aurora's TLS hostname through the local tunnel. It assumed
`users_owner` and committed these migrations together:

1. `001_users.sql`
2. `002_runtime_protection.sql`
3. `003_recovery_audit.sql`

The runner was repeated successfully and skipped all recorded migrations.
Future migration jobs inside the VPC can use the normal CLI with injected
environment variables and the writer hostname. For a laptop tunnel, preserve
the Aurora writer hostname as the TLS server name; do not disable verification.
Do not point the local development `.env` at Aurora or load its plaintext local
credentials into the AWS runtime.

## Verification

Eight tables exist, all owned by `users_owner`:

- `users."user"`
- `users.audit_log`
- `users.identity_job`
- `users.audit_import_event`
- `users.audit_import_cursor`
- `users.auth_rate_limit`
- `users.recovery_audit_event`
- `users.schema_migration`

Both runtime and migration logins authenticate. A real runtime connection can
read the user and recovery-audit tables. Privilege queries confirmed runtime
SELECT/INSERT on audit_log, with UPDATE/DELETE/TRUNCATE denied, schema CREATE
denied, and no membership in users_owner.

At the initial schema verification, the user and audit-log tables each contained zero rows. No Root
Admin or other account was created, no Cognito changes were made, and no other
service schema was migrated. Database readiness does not establish application
deployment, recovery-pipeline activation, or live authentication acceptance.

The migration secret must remain restricted to deployment operators/jobs; do not
give its ARN or read permission to the running API task. It is retained if its
CloudFormation stack is deleted and continues to incur storage charges until
explicitly removed.

## Fresh Root Admin bootstrap — 13 October 2026

After explicit approval to delete and recreate the selected existing Cognito
account, that exact old identity was removed and the existing
`user-service/scripts/bootstrap-root.js` was run against Aurora with runtime
credentials and verified TLS. No local test records were imported.

- New Cognito `sub` / Aurora `user_id`: `79daf57c-8091-70b9-9e5b-8257cc054acc`.
- New Cognito username: `crm-efa2c940-1a73-4b51-8185-a048c32883b8`.
- Database role: `Admin`, with `is_root_admin=true` and `status=Active`.
- Bootstrap job: `efa2c940-1a73-4b51-8185-a048c32883b8`, `Complete`.
- Creation audit record: `d2aef80a-fe36-4b27-a222-3e101b57e56a`, actor `system:bootstrap`.
- Cognito status: `FORCE_CHANGE_PASSWORD`; a new email invitation was requested.
- Verification found exactly one Aurora user and matching identity IDs.

Password replacement and TOTP enrollment still require the account holder.

This records the original bootstrap. Since migration 004, a newly bootstrapped Root
Admin starts as `PendingRegistration` and becomes `Active` at the first complete login.
Inbox delivery and interactive login have not been verified. The Cognito browser
client still allows only `http://localhost:5173/auth/callback` and logout to
`http://localhost:5173/`. The CRM backend must point to Aurora for this new profile
to work; local application environment files were not changed by bootstrap.
