# Phase 4.4 synthetic test-account provisioning

This is a **preparation guide**. The provisioning script has not been run and this change did not connect to a database or create users, passwords, local configuration, or credential files.

## Scope and administrator isolation

The current shared staging project is `dxsgmrvdkydyxxzwxtoy`. The script is deliberately limited to the four non-admin test roles: `CADET`, `SENIOR`, `PLATOON_SENIOR`, and `DRILL_INSTRUCTOR`. Its output names those roles explicitly. It never claims that all five roles were provisioned.

`ADMIN_ANO` is globally privileged in the shared staging dataset. The script's fixed role allowlist excludes it, and the admin guard hard-fails if an admin spec is ever supplied. An acknowledgement flag cannot override that guard. Admin acceptance requires a **separate sanitized test database**: a dedicated Supabase project or isolated deployment/database whose records are synthetic only, with separate credentials, and whose host/database identity is separately reviewed and allowlisted in a distinct provisioning path. Do not point an admin-capable script at the shared staging project. This script cannot target that future isolated database.

The four non-admin accounts share one synthetic platoon scope. Before writes, the transaction searches for every existing user whose `platoonName` is `TEST-PHASE44-PWA`; any user whose email is not one of the four configured synthetic addresses aborts provisioning. The Senior assignment references only the synthetic Cadet ID. Platoon Senior and Drill Instructor assignments reference only the newly created synthetic Platoon ID. Existing users are never updated or deleted.

## Runtime and TLS safeguards

The installed runtime is Prisma ORM and `@prisma/client` 6.19.3, using Prisma's built-in Rust query engine; this worktree does not install `pg` or a PostgreSQL driver adapter. The script requires the direct endpoint `db.dxsgmrvdkydyxxzwxtoy.supabase.co:5432/postgres`, username `postgres`, one `sslmode=require`, one `sslaccept=strict`, and one `sslrootcert` pointing to a local root CA file. It rejects duplicate query parameters, extra SSL parameters, pooler hosts, other project hosts, other databases, and other users. Prisma 6 documents `sslaccept=strict` and `sslrootcert` for certificate validation; strict validation also requires the certificate identity to match the requested hostname. [Prisma ORM v6 PostgreSQL TLS options](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql)

Before schema or account checks, the script resolves the pinned host and checks the live connection's reported database, role, schema, server address, port, PostgreSQL 17 version, and TLS state against the resolved endpoint. The Prisma client receives only the URL from the private provisioning file. It does not read `DATABASE_URL` or `DIRECT_URL`, and it does not load `.env` files.

## Schema and migration preflight

Before a write transaction, the script checks every User, Platoon, assignment, and OtpChallenge column used by its reads/writes, plus the `Role`, `AccountStatus`, and `OtpPurpose` enum values. An absent migration row is treated as not applied; a rolled-back-only row is also not applied. An applied row, incomplete row, duplicate row, or row with both `finished_at` and `rolled_back_at` aborts. An unavailable migration ledger aborts. The script never runs a migration.

### Read-only staging preflight mode

The dedicated `--preflight-only` mode reports whether the four non-admin roles are eligible without entering account provisioning:

```sh
cd backend && npx ts-node src/scripts/provisionStagingTestAccounts.ts --preflight-only
```

It reads only the existing mode-restricted `backend/.local/staging-provisioning.env` file. Missing, duplicate, unexpected, or inherited conflicting `NCC_STAGING_*`, `DATABASE_URL`, or `DIRECT_URL` settings block it; inherited values are never merged or used as fallback. The command does not create configuration or credential files. It checks that the credential destination is private and currently absent, but does not write there.

Before catalog or account checks, it opens a serializable transaction and makes `SET TRANSACTION READ ONLY` its first SQL statement. It then verifies the configured pinned host, resolved server address, database/role/schema, port, PostgreSQL 17 and active TLS; checks the required columns and enums, assignment unique indexes and foreign keys, Phase 2.1 migration state, all five reserved synthetic identity keys, the reserved platoon scope, and a current Cadet email proof. The OTP proof is selected only; it is not consumed. The fixed role allowlist makes `ADMIN_ANO` ineligible for shared staging, regardless of the report's other results.

Each check prints `PASS` or `FAIL`, followed by a redacted target and either `READY FOR FOUR-ROLE PROVISIONING` or `NOT READY`. A ready result is a preflight observation only; it does not provision accounts. This command is documented but has **not** been executed in this task. Automated coverage uses a mocked Prisma transaction and does not connect to staging.

## Cadet email proof and login OTP

The Cadet's `emailVerified` flag is set only after a current, unexpired `REGISTRATION_EMAIL` proof exists for the exact configured email. To create that proof without submitting a registration, use the existing registration verification UI or endpoints:

1. Request an email challenge through `POST /api/auth/registration/request-otp` with `{ "channel": "email", "destination": "<configured-cadet-test-email>", "name": "TEST Phase 4.4 CADET" }`.
2. Read the message in the authorized controlled test inbox and submit `{ "channel": "email", "challengeId": "<returned-challenge-id>", "otp": "<inbox-code>" }` to `POST /api/auth/registration/verify-otp`.
3. Stop before submitting the registration form. The script then selects the unconsumed proof for that exact address and atomically consumes it inside the account transaction. A missing, expired, mismatched, already-consumed, or concurrently consumed proof aborts.

This is registration-email proof only. It does not bypass login OTP. Login OTP remains enabled for all four roles. The current frontend's final registration submission contract still requires a mobile challenge as well as an email challenge; that separate contract mismatch does not prevent the email-only proof from being requested and verified, and no registration OTP behavior is changed here.

## Private local configuration

The repository ignores `/backend/.local/`. If a later authorized operator prepares a run, create and protect the directory and file:

```sh
mkdir -p backend/.local
chmod 700 backend/.local
touch backend/.local/staging-provisioning.env
chmod 600 backend/.local/staging-provisioning.env
```

Populate the file locally. Never paste values into chat or place them in tracked files. The expected project reference is fixed in code; the file must match it exactly. The database URL must include the exact TLS options and direct hostname above. The root CA path must point to a readable local CA file outside the repository. Cadet, Platoon Senior and Drill Instructor use role-specific Gmail plus-addresses with the same dedicated test Gmail username. Senior uses the explicitly authorized, direct (non-plus) Gmail address supplied by the project owner, stored only in this private file. The alias username accepts 6–30 ASCII letters, digits or periods; periods cannot be consecutive or at either end. The Senior mailbox must be distinct from the alias mailbox (Gmail usernames differing only by periods are treated as the same mailbox). Whitespace around an address is trimmed and case is normalized before comparisons; normalized full addresses must be unique. `ADMIN_ANO` has no provisioning email; the preflight derives a synthetic Admin alias from the test username only for collision detection.

```dotenv
NCC_STAGING_PROVISIONING_ENABLED=true
NCC_STAGING_EXPECTED_PROJECT_REF=dxsgmrvdkydyxxzwxtoy
NCC_STAGING_DATABASE_URL="postgresql://postgres:<PASSWORD>@db.dxsgmrvdkydyxxzwxtoy.supabase.co:5432/postgres?sslmode=require&sslaccept=strict&sslrootcert=%2FUsers%2F<USER>%2F.ncc-test%2Fsupabase-root-ca.pem"
NCC_STAGING_SSL_ROOT_CERT=/Users/<USER>/.ncc-test/supabase-root-ca.pem
NCC_STAGING_TEST_ROLES=CADET,SENIOR,PLATOON_SENIOR,DRILL_INSTRUCTOR
NCC_STAGING_TEST_EMAIL_CADET=<TEST_GMAIL_USERNAME>+ncc-test-cadet@gmail.com
NCC_STAGING_TEST_EMAIL_SENIOR=<OWNER_AUTHORIZED_SENIOR_GMAIL_ADDRESS>
NCC_STAGING_TEST_EMAIL_PLATOON_SENIOR=<TEST_GMAIL_USERNAME>+ncc-test-platoon-senior@gmail.com
NCC_STAGING_TEST_EMAIL_DRILL_INSTRUCTOR=<TEST_GMAIL_USERNAME>+ncc-test-drill-instructor@gmail.com
```

Configuration is parsed from this one file, with duplicate and unknown keys rejected. Inherited environment variables cannot fill missing configuration. The configuration directory and file must have mode `700` and `600` respectively.

## Transaction and local credentials

The script is create-only and idempotent. Partial or conflicting identifiers, account sets, assignment sets, or reserved platoon scope abort without repair. A complete pre-existing set is reported as `already-present`; if its local credential file is absent, it is reported separately as `already-present-credentials-unavailable`. Existing accounts are not reset to recover passwords.

For a new set, generated passwords are bcrypt-hashed. A mode-`600` credential file is atomically created without overwriting an existing file, immediately before writes inside the serializable database transaction. If the transaction fails, cleanup checks that the file still has the same device/inode created by that run before unlinking it. A cleanup failure reports a safe error code without printing credential content. Account writes and proof consumption are in the same database transaction.

After the private config and controlled inbox proof are prepared and an operator explicitly authorizes execution, the four-role command is:

```sh
cd backend && npx ts-node src/scripts/provisionStagingTestAccounts.ts
```

The command has **not** been executed. It prints role names and safe status codes only. It writes credentials only to `backend/.local/staging-test-credentials.txt`; never commit or share that file. Admin provisioning is not supported by this command and requires the dedicated sanitized database path described above.
