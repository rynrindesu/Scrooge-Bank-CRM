# User-service database setup and protection

The users schema has three separate roles:

| Role | Purpose | Access |
|---|---|---|
| `users_owner` | Non-login object owner | Owns schema, tables, indexes and trigger functions |
| `users_migrator` | Deployment/migration login | Can `SET ROLE users_owner`; used by the migration command |
| `users_svc` | Runtime login | Schema USAGE; explicit table permissions below; no role memberships |

Runtime receives SELECT/INSERT/UPDATE on users and jobs; SELECT/INSERT on audit records
and imported-event IDs; SELECT/UPDATE on the importer cursor; and SELECT/INSERT/UPDATE/DELETE
on expiring rate-limit buckets. It cannot write migration history, create schema objects,
change trigger functions, delete users, modify existing audit rows, or truncate tables.
Triggers also reject audit UPDATE/DELETE/TRUNCATE and user DELETE/TRUNCATE. Owners and
database administrators remain trusted recovery/migration operators: PostgreSQL ownership
inherently permits DDL. This is protection against the runtime credential, not against a
compromised administrator. It is not an external WORM archive.

## Fresh local installation

Use Node 22+ and Docker Desktop. From the repository root, set three separate local
passwords interactively (zsh):

```sh
read -s 'LOCAL_POSTGRES_ADMIN_PASSWORD?Local PostgreSQL administrator password: '
read -s 'USERS_DB_PASSWORD?Local runtime database password: '
read -s 'USERS_MIGRATION_DB_PASSWORD?Local migration database password: '
export LOCAL_POSTGRES_ADMIN_PASSWORD USERS_DB_PASSWORD USERS_MIGRATION_DB_PASSWORD
docker compose -f compose.users.yaml up -d postgres
```

Compose binds port 5433 to loopback and persists the named volume. Its SQL initializer
reads passwords from environment variables, creates roles/schema, and assigns passwords.
It does not create service tables. SQL loading works on Docker Desktop mounts where
executing a shell initializer is disallowed. `init-users-local.sh` is a manual psql wrapper
for the same SQL, if needed; it is not the Compose entrypoint.

Put both runtime and migration credentials in ignored `user-service/.env`, following
`.env.example`. Keep the separate `users_migrator` credential under these variables:

```dotenv
MIGRATION_DB_SECRET_ARN=local:MIGRATION_DB_SECRET_JSON
MIGRATION_DB_SECRET_JSON='{"username":"users_migrator","password":"YOUR_SEPARATE_MIGRATION_PASSWORD"}'
```

Set `.env` to mode 0600. Both local commands load this file; the API connects as
`users_svc`, while the migration command uses `MIGRATION_DB_SECRET_ARN` and refuses
to fall back to runtime credentials. From the repo root, run
`npm run migrate --workspace user-service`. The
runner checks the session login, assumes `users_owner`, takes the migration advisory lock,
and commits all pending migrations plus their history entries in one transaction.

## Existing local volume (including applied 001)

Do not reset volumes, drop tables, remove migration history, or rerun 001 manually.
Changing Compose environment variables does not change existing database passwords.

1. Back up `crm` using the database administrator and retain the existing runtime credential.
2. Run `setup-users.sql` as the administrator, with psql `ON_ERROR_STOP=1`. For the current
   local container, from the repo root:

   ```sh
   docker exec -i crm-users-local-postgres-1 psql -U postgres -d crm -v ON_ERROR_STOP=1 < infrastructure/sql/setup-users.sql
   ```

   It transfers only objects in the `users` schema. It refuses privileged runtime roles,
   runtime role memberships, or runtime database ownership. It neither changes existing
   passwords nor removes rows. The administrator must own/inherit the existing objects
   and be able to grant/assume `users_owner`; a managed database's administrator may need
   the existing owner's membership assigned by its infrastructure owner first.
3. Set a separate `users_migrator` password through an administrative session, save it in
   `MIGRATION_DB_SECRET_JSON` in `.env` as above, and run the migration command. Schedule steps 2–3 together:
   transferring ownership may temporarily remove runtime access before 002 restores the
   explicit grants. If migration fails, retain the database and repair/retry; do not restore
   broad runtime ownership as a workaround.
4. Verify with `verify.sql` and a normal API health/authentication check. Migration 002
   preserves users, audit rows, jobs, importer deduplication and cursor state. It adds
   audit timestamps if missing, installs TRUNCATE guards, and adds the credential-event
   authentication cutoff with default zero. Repeating the migration command is a no-op.

## Fresh Aurora setup (instructions only; no deployment performed)

Run `setup-schemas.sql` through **psql**, once, as the infrastructure administrator. Its
relative include invokes `setup-users.sql`; do not paste psql include commands into the
RDS Query Editor. Other services retain their existing setup contract. Shared setup no
longer precreates `users.audit_log`: user-service migrations own its definition.

Set separate runtime and migration Secrets Manager credentials. The migration job sets
`MIGRATION_DB_SECRET_ARN`, DB host/port/name/schema and verified TLS settings; invoke
`node scripts/migrate.js` with injected environment variables. Only that job may read the
migration secret. The API task receives only the runtime `DB_SECRET_ARN`. Future migrations
must explicitly grant any new runtime permissions; default grants do not expose new tables.
No Aurora instance, role, password or infrastructure was changed by this implementation.

For the **old shared setup already run but 001 not yet applied**, the administrator setup
transfers the existing audit table first. The runner validates its base column types and
nullability before 001 adopts it; 002 adds missing timestamps and consistent guards/grants.
Existing audit records are retained. An unsupported table definition fails and requires
administrator review rather than being silently accepted by IF NOT EXISTS. For an already
applied 001, only 002 runs. The small 001 adoption edit is exclusively for not-yet-migrated
installations; it is not the upgrade mechanism.

`local-passwords.sql` now consumes per-role environment variables rather than tracked
literal passwords. It changes every listed role's password only when deliberately run;
use targeted ALTER ROLE for individual rotations. `set-passwords.template.sql` is a template.

## Verification completed, 10 October 2026 (Singapore)

- A disposable PostgreSQL 16 cluster passed fresh shared setup, applied-001 upgrade and
  legacy shared-audit adoption; migration repetition was a no-op in each scenario.
- Real runtime login tests exercised allowed service writes and denied audit mutation,
  TRUNCATE, trigger replacement, DROP TABLE, schema DDL, migration-history writes and SET ROLE.
- Real transactions proved importer deduplication, unchanged replay cursor/jobs, and
  rollback of deduplication when an audit write fails.
- The Docker SQL initializer completed on a separate empty disposable cluster.
- Local `crm` migration 002 was applied after a private backup. All 5 users, 140 audit rows,
  10 jobs, 51 imported-event IDs and the cursor present immediately before migration were
  preserved unchanged (excluding the new zero-default user column).
- Local audit ownership is `users_owner`; runtime has INSERT/SELECT, lacks UPDATE/DELETE/
  TRUNCATE and schema CREATE, and cannot assume the owner/migration roles.

To rerun the database integration checks, start a disposable PostgreSQL 16 cluster on
loopback port 55433 with the **synthetic test password** `isolated-test-only`, then run:

```sh
RUN_ISOLATED_DB_TESTS=true node user-service/tests/database.integration.js
```

The script creates uniquely named `cs301_test_*` databases and test roles on that cluster;
never point it at shared/live infrastructure. It refuses the live local port 5433.
