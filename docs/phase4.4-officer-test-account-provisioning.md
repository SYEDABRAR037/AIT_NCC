# Phase 4.4: two-officer staging test accounts

This is a separate create-only path for `SENIOR` and `PLATOON_SENIOR`. It does not require or read a Cadet registration email proof. It keeps normal password authentication and login OTP enabled. It does not enable an OTP exemption.

## Safety and scope

The script is pinned to the existing staging project reference `dxsgmrvdkydyxxzwxtoy`, its direct PostgreSQL 17 endpoint, and a strict TLS root-certificate check. It rejects other hosts, ports, databases, users, SSL parameters, inherited provisioning environment variables, missing schema fields, and unsafe Phase 2.1 migration states. It confirms the live connection identity before database inspection. Do not edit those checks to make a preflight pass.

The account emails and database URL come only from the ignored local configuration file. The Senior address must be the owner-authorized direct Gmail address; the Platoon Senior address must use the dedicated Gmail username and exact `+ncc-test-platoon-senior` suffix. The two addresses must identify distinct Gmail inboxes. The generated password file is create-only and is never printed by the script.

The two officer accounts plus their private credentials are not sufficient to exercise scoped roster screens: the schema's `SeniorAssignment` requires a Cadet foreign key. Therefore this path creates one additional, clearly synthetic `TEST Phase 4.4 Officer Scope Cadet` row using the reserved `@ncc.local.test` address, a random password hash that is not saved, and no verified-email flag. It exists only to scope the Senior's assignment. It is not a login account provided to the owner, is not created through the registration API, and has no registration proof. The script assigns that row only to the synthetic Senior. It assigns the Platoon Senior only to the synthetic test platoon. It does not assign any existing cadet or create an Admin/ANO account.

Any email, regimental number, college roll number, reserved platoon name, or conflicting assignment already in use causes a safe abort. A complete existing set is reported unchanged; it is never reset, updated, deleted, or given replacement passwords. A transaction failure removes only the credentials file inode created by that run.

## Private setup

The script expects this local-only file, which is ignored by Git:

`backend/.local/staging-officers-provisioning.env`

The containing `.local` directory and file must both be mode `700` and `600`, respectively. Use the already installed root CA at `$HOME/.ncc-test/supabase-root-ca.pem`. Do not put any values in chat or tracked files.

Template (replace placeholders locally; the Senior field must contain the exact owner-authorized address, and the alias must use the dedicated test Gmail username):

```dotenv
NCC_STAGING_OFFICERS_PROVISIONING_ENABLED=true
NCC_STAGING_OFFICERS_EXPECTED_PROJECT_REF=dxsgmrvdkydyxxzwxtoy
NCC_STAGING_OFFICERS_DATABASE_URL="postgresql://postgres:<PASSWORD>@db.dxsgmrvdkydyxxzwxtoy.supabase.co:5432/postgres?sslmode=require&sslaccept=strict&sslrootcert=%2FUsers%2F<USER>%2F.ncc-test%2Fsupabase-root-ca.pem"
NCC_STAGING_OFFICERS_SSL_ROOT_CERT=/Users/<USER>/.ncc-test/supabase-root-ca.pem
NCC_STAGING_OFFICERS_TEST_ROLES=SENIOR,PLATOON_SENIOR
NCC_STAGING_OFFICERS_TEST_EMAIL_SENIOR=<OWNER_AUTHORIZED_DIRECT_GMAIL>
NCC_STAGING_OFFICERS_TEST_EMAIL_PLATOON_SENIOR=<DEDICATED_GMAIL_USERNAME>+ncc-test-platoon-senior@gmail.com
```

The username presented for login is the account email. Its regimental number is also an accepted identifier if the current login screen/API supports it. The generated credentials are saved to the ignored file `backend/.local/staging-officer-test-credentials.txt` with mode `600`.

## Commands

Read-only preflight:

```sh
cd backend && npx ts-node src/scripts/provisionStagingOfficerTestAccounts.ts --preflight-only
```

Create-only provisioning, after a successful preflight and with the private configuration ready:

```sh
cd backend && npx ts-node src/scripts/provisionStagingOfficerTestAccounts.ts
```

Do not run the creation command unless the output identifies the pinned staging target and the preflight reports `READY FOR TWO-OFFICER PROVISIONING`. The command retains the TLS, live identity, schema, migration, collision, and create-only checks.

## Admin/ANO isolation

`ADMIN_ANO` is globally privileged and is explicitly rejected by both shared-staging provisioners. Do not add it to either role list or create it in shared staging. No isolated sanitized database has been identified or allowlisted for this task, so this work does not provide an executable Admin provisioner and does not create Admin credentials. Admin testing requires a separate database/project and backend whose identity is explicitly pinned and verified, synthetic-only contents are established, and whose credentials and environment are separate from shared staging. A config acknowledgement alone is not isolation.

## Current run status

No database was contacted and no records or credential files were created during this implementation. The private officer configuration file and generated credentials file are absent. Until the private config is prepared and every preflight passes, the two accounts do not exist as a result of this task and no login passwords are available.
