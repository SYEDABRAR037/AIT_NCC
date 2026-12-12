# AIT NCC Attendance Migration Review

**Review date:** 12 December 2026 (Asia/Kolkata)
**Scope:** Prisma migration source review and a disposable loopback PostgreSQL rehearsal. No staging/production database was contacted; no hosted migration was applied.

## Executive decision

The chain is chronologically ordered and all eight migration SQL files applied successfully, in timestamp order, to disposable local PostgreSQL 18.4 databases. Synthetic pre-existing attendance remained intact after the additive migrations. Prisma validation passes. The rehearsal does not establish target database size, privileges, migration duration under production load, or compatibility with any hosted schema.

Two release conditions remain:

1. Apply migrations before deploying application code generated from the current Prisma schema. That code can query newly defined TrainingSession fields and lifecycle columns; queries against a database before those columns exist can fail.
2. The lifecycle rollback is destructive. Its former “Reversible” label has been corrected to identify it as a data-destroying teardown; it drops biometric consent, enrollment, verification and correction rows along with columns. It is not a routine operational rollback.

The database owner must approve migration order, runtime role/RLS prerequisites, a maintenance window and backup/rollback plan before staging deployment.

## Migration inventory and order

The migration lock declares PostgreSQL. Timestamp order is:

| Migration | Status relative to PR #59 base | Effects |
|---|---|---|
| 20261107000000_init_baseline | Existing history | Initial public schema: enums, 39 tables, indexes, uniqueness constraints and foreign keys. Fresh-database baseline, not safe to replay over populated schema. |
| 20261116000000_cadet_performance_analytics | Existing history | Adds PerformanceAssessment and PerformanceScoreSnapshot, indexes and a four-column snapshot uniqueness constraint. Assessment cadet delete cascades; evaluator delete is restricted; snapshot cadet delete cascades. |
| 20261116010000_auth_session_hardening | Existing history | Adds OtpChallenge.rememberMe BOOLEAN NOT NULL DEFAULT false; existing rows receive false. |
| 20261128120000_staging_trusted_devices | Existing history | Adds TrustedDevice, unique token hash, lookup/expiry indexes and user FK with delete cascade. |
| 20261201123000_face_attendance_and_consent_lifecycle | In committed branch diff for PR #59 | Adds nullable lifecycle columns and four tables with indexes, FKs, conditional RLS and grants. No explicit backfill. |
| 20261201140000_registration_requested_platoon | Existing history | Adds nullable User.requestedPlatoonName; no backfill. |
| 20261202100000_authoritative_cadet_category | Existing history | Creates CadetCategory if absent, adds nullable User.cadetCategory and an index; no backfill. |
| 20261210120000_training_session_attendance_window | Deferred candidate outside active migration path | Preserved under `backend/prisma/deferred-migrations/20261210120000_training_session_attendance_window/`; not part of the current release. Its three unused nullable fields were removed from the current Prisma schema so generated queries do not expect absent columns. |

The proposed biometric release applies the 12/1 lifecycle migration, after verifying the existing migration ledger. The 12/10 attendance-window candidate is preserved outside `prisma/migrations` and excluded from this release. No historical or applied migration was rewritten; the 12/1 rollback warning comment was corrected.

## 12/1 lifecycle migration details

### Columns and nullability

- User.wingCategory TEXT: nullable; existing rows remain null.
- TrainingSession.notes TEXT, pausedAt TIMESTAMP(3), activeOperatorId TEXT, operatorLeaseToken TEXT, operatorLockedAt TIMESTAMP(3), operatorLockExpiresAt TIMESTAMP(3): all nullable.
- TrainingAttendance.correctionReason TEXT and verificationAttemptId TEXT: nullable.
- Types and nullability match the reviewed Prisma model.

Existing rows remain valid because added columns are nullable and no backfill is needed. The current application version must still follow the migration: Prisma queries selecting a field absent from PostgreSQL fail even when that field is nullable.

### Tables and required fields

| Table | Required fields/defaults | Optional fields |
|---|---|---|
| BiometricConsent | text primary key; subject ID, purpose (SQL default ATTENDANCE_1_TO_1), provider type (SUBJECT default), policy version/hash required; consent/create timestamps default to now | guardian evidence and revocation actor/time/reason |
| BiometricEnrollment | text primary key; cadet ID; status defaults to NOT_ENROLLED; updatedAt required with no SQL default | consent grant, encrypted template, provider ID, quality, enrolling actor/time, revocation/failure |
| BiometricVerificationAttempt | text primary key; session, operator and outcome required; create time defaults to now | matched cadet, challenge, PAD outcome, score, duration, provider |
| AttendanceCorrectionLog | text primary key; attendance/session/cadet, previous/new status, reason and correcting actor/name required; create time defaults to now | previous/new methods |

BiometricEnrollment.updatedAt has no database default, consistent with Prisma @updatedAt behavior. Non-Prisma SQL writers must supply it. The consent purpose default remains 1:1 for compatibility; every 1:N writer must explicitly bind ATTENDANCE_1_TO_N and the exact policy version/hash. The 1:N policy remains unpublished.

### Indexes and uniqueness

- TrainingSession(activeOperatorId).
- Consent lookup on subjectCadetId, purpose, revokedAt.
- Partial unique consent index on subjectCadetId and purpose where revokedAt is null.
- Enrollment unique cadetId; status and consentGrantId indexes.
- Verification attempts on sessionId/createdAt and matchedCadetId.
- Correction logs on sessionId/createdAt and cadetId.
- TrainingAttendance(sessionId, cadetId) uniqueness already exists in the baseline and remains the duplicate guard.

No indexes are added for several referencing FK columns, including correction attendanceId/correctedById, enrollment enrolledByUserId, and attempt operatorId. PostgreSQL does not automatically index referencing columns. This is not a correctness failure, but parent deletion or some lookups may scan child tables as volume grows. Have the database owner assess expected volume and deletion operations.

### Foreign keys and delete actions

- Consent subject to User: CASCADE; revoker to User: SET NULL.
- Enrollment cadet to User: CASCADE; consent grant to consent: SET NULL; enrolling user to User: SET NULL.
- Verification session/operator to parent: CASCADE; matched cadet to User: SET NULL.
- Correction attendance/session/cadet/corrector to parent: all CASCADE.

These actions can delete biometric, verification and correction history when a user, session or attendance row is hard-deleted. The explicit consent-withdrawal endpoint separately revokes grants, nulls the enrollment ciphertext and deletes the legacy template transactionally; hard-delete retention behavior still needs institutional approval. Direct deletion of a consent row sets enrollment.consentGrantId to null but does not clear encryptedTemplate. Readiness rejects that orphan, but the ciphertext persists until the lifecycle deletion path clears it.

TrainingAttendance.verificationAttemptId is nullable and is written by the canonical writer, but the current Prisma schema has no relation/FK to BiometricVerificationAttempt. This permits dangling IDs if future code bypasses the writer or attempts are deleted independently. Current canonical writes create the attempt and attendance in one transaction, but the database does not enforce the relationship.

### RLS, grants and deployment prerequisites

RLS is enabled on the four new public tables. SQL conditionally revokes anon/authenticated and grants CRUD plus a broad table policy to ncc_app_runtime only if that role exists. If ncc_app_runtime is absent when the migration runs, RLS remains enabled without that runtime grant/policy. Before staging, verify the role exists, the migration role can create grants/policies, and the actual backend DB role receives intended access. Test with that runtime role in a disposable database. Schema validation cannot prove privilege behavior.

The policy USING(true)/WITH CHECK(true) relies on the backend runtime being the trusted access path; it is not subject-level row isolation. Confirm browser-facing database roles remain revoked and service credentials are not exposed.

## Locks and duration

No database size or migration execution was measured, so a numeric duration is not supported by evidence.

- Nullable column additions without volatile defaults are usually metadata operations but still require strong table locks briefly.
- Plain CREATE INDEX, not CONCURRENTLY, blocks writes on the indexed table during construction. The new lifecycle index targets TrainingSession; newly created tables start empty on a fresh application.
- Adding validated CHECK constraints to an existing TrainingSession scans rows and uses an ALTER TABLE lock. Plan a quiet window and inspect table size and lock activity first.
- FK additions validate referenced rows and take locks. The new-side tables are empty on a fresh database; parent tables are existing.
- The 12/10 checks also scan TrainingSession. Existing rows pass because new columns are null, but scan duration and lock impact still depend on table size/workload.

## Idempotency and schema details

The 12/1 SQL uses IF NOT EXISTS for several columns/tables/indexes but adds foreign keys without IF NOT EXISTS. This fits a migration ledger's single-run model; it is unsafe to rerun manually after partial application. If an out-of-band table or column exists with a different shape, IF NOT EXISTS can conceal drift until a later constraint or query fails. Inspect actual migration history/schema before applying; do not use reruns as drift repair.

The 12/10 SQL uses unqualified TrainingSession whereas earlier SQL names public.TrainingSession. Under the normal PostgreSQL search_path it resolves to public, matching Prisma's @@schema("public"); ensure deployment uses the expected search_path. Its timezone check enforces nonempty text, not a valid IANA zone, so application validation must validate the identifier. The checks enforce paired start/end, end after start, and timezone present when a window starts. All-null values remain allowed.

Prisma validation passed. It does not execute migrations or compare against a live database.

## Compatibility and backfill

- No migration in this chain performs UPDATE, DELETE or biometric backfill.
- Analytics/device migrations create new tables and do not transform existing records.
- Existing User and TrainingSession rows remain valid with null new optional fields.
- The partial unique index is safe on a genuinely new empty consent table. If CREATE TABLE IF NOT EXISTS finds an out-of-band populated table, duplicate active grants could make index creation fail; inspect first.
- The 12/10 fields have no defaults; existing sessions remain null.
- Current Prisma schema includes attendance-window fields. Do not run the corresponding app against a database lacking the 12/10 migration.

## Rollback

The 12/1 rollback.sql is destructive. It drops AttendanceCorrectionLog, BiometricVerificationAttempt, BiometricEnrollment and BiometricConsent, then drops new TrainingAttendance, TrainingSession and User columns. That permanently destroys their data. Its header now requires explicit per-session database-owner acknowledgement; without that setting, the script raises before any drops. The archive note still does not define or verify an archive procedure. Do not use it on staging/production as a routine rollback.

The 12/10 migration has no rollback SQL. Removing its columns/checks would require a separately reviewed compensating migration and would discard any populated window values. Prefer rolling application code back while retaining additive columns, after confirming the prior binary tolerates them. Do not automatically drop columns.

## Recommended deployment order

1. Database owner reviews schema/migration diff, current migration ledger, runtime role/RLS prerequisites and backups.
2. On a uniquely named disposable local PostgreSQL database, apply full history from scratch; verify schema, constraints, runtime-role grants/RLS and relevant Prisma writes; test failure cleanup and record duration. Phase 4.13 completed this rehearsal on loopback only; see the evidence below.
3. For staging, compare actual migration ledger/schema and plan a maintenance window. Never replay the baseline against an existing database.
4. Apply approved additive migrations, verify, then deploy compatible backend code. Deploy the frontend after the backend API contract is available.
5. Keep biometric policy/provider/model/PAD gates closed. Schema availability is not biometric clearance.

## Findings needing owner or maintainer action

1. Keep the destructive rollback restricted to disposable teardown; approve a non-destructive operational rollback/forward-recovery plan for any shared database.
2. Confirm ncc_app_runtime and managed database role/grant/RLS behavior before applying the migration.
3. Decide retention for cascading verification/correction rows and consent deletion.
4. Assess indexes for high-volume FK deletion/reference paths and decide whether verificationAttemptId needs a database relation.
5. Review the Phase 4.13 disposable-PostgreSQL evidence and then obtain database-owner approval for the actual target migration ledger, role/grants, backups, operational window and rollback plan before staging.

## Phase 4.13 — Migration rehearsal and legacy UI audit

### Disposable PostgreSQL evidence

The local PostgreSQL service was PostgreSQL 18.4 on `127.0.0.1:5432`. The final two-database rehearsal used `ncc_mig_absent_ef394c` (role absent) and `ncc_mig_present_ef394c` (role present); a focused role permission rerun used `ncc_mig_runtime_cf9d42`. Every database was dropped and queried from `pg_database` to confirm removal. A temporary `ncc_app_runtime NOLOGIN` role was created only after verifying that it did not exist, then dropped and verified absent. No hosted `DATABASE_URL` or `DIRECT_URL` was used.

- All eight `migration.sql` files applied in timestamp order on fresh databases.
- In the role-absent case, the four biometric tables had RLS enabled, zero `ncc_app_runtime` policies and zero grants for that absent role. The migration succeeds but the intended runtime role cannot use those tables. This is fail-closed and an operational prerequisite, not an access-control bypass.
- In the role-present case, the migration created four `ncc_app_runtime_all` policies and 16 CRUD privileges (four tables × four privileges). With `SET ROLE ncc_app_runtime`, a synthetic consent insert and read succeeded. This checks database grants/RLS, not the hosted application's actual credential or other application queries.
- A synthetic `TrainingAttendance` row inserted before the 12/1 migration remained present after the full history. The same compatibility check passed after the 12/1 teardown drill; the biometric tables and lifecycle columns were removed, while the unrelated synthetic attendance row remained. Thus the rollback is destructive to its own added biometric/lifecycle data and does not restore a pre-feature schema in every respect (the later 12/10 columns remain).
- The attendance-window migration rejected `end <= start`; valid `Asia/Kolkata` values were accepted. A nonempty invalid zone label (`Not/AReal_Zone`) also passed the SQL constraint, confirming the constraint checks presence, not IANA validity.
- On an empty synthetic table, the 12/10 migration completed in approximately 0.024 seconds. With an `ACCESS SHARE` lock held on `TrainingSession` for a planned 1.4 seconds, the migration took approximately 1.17 seconds from launch after the holder started, demonstrating that its `ALTER TABLE` waits for conflicting locks. These short timings are not production estimates and do not quantify a large-table constraint scan.
- All eight migration SQL files completed in timestamp order in both final full-history databases. During rehearsal, early harness iterations were cleaned up after test-script issues (a duplicate attendance-window apply, an unquoted camel-case SQL column, and a missing synthetic parent row in the role-present fixture). The final combined role-present run executed the permission check and insert/read, but its assertion parsed the trailing `RESET` output instead of the successful SELECT result. The isolated corrected run (`ncc_mig_runtime_cf9d42`) passed the four-policy/16-grant assertion and actual `SET ROLE` insert/read, then cleaned up. These are harness issues, not migration SQL failures; they are disclosed here rather than counted as green runs.

### Finding disposition

| Finding | Classification and consequence | Safe disposition |
|---|---|---|
| 12/1 rollback labeled reversible | Defect in operator-facing warning; the SQL drops consent, enrollment, attempt and correction rows, and lifecycle columns. | Fixed the misleading header and added a per-session explicit acknowledgement guard before any drops. Do not run as application rollback. Retain data and roll forward or use a separately reviewed compensating migration. |
| Conditional grants/policies require `ncc_app_runtime` | Operational prerequisite with fail-closed behavior. If absent, RLS remains enabled without runtime policy/grants and application writes fail. | Do not silently rely on superuser/table-owner behavior. Database owner must establish and verify the exact runtime role before migration/application deployment. Local absent/present behavior verified. |
| Missing indexes on some FK child columns | Performance/maintenance risk, not relational correctness defect. Parent deletes and some lookups can scan child tables; indexes add storage and write cost and index creation can block writes. | No indexes added without production row counts, query plans and owner approval. Assess `AttendanceCorrectionLog.attendanceId`, `correctedById`, `BiometricEnrollment.enrolledByUserId`, and `BiometricVerificationAttempt.operatorId` against real workload before a separate additive migration. |
| `TrainingAttendance.verificationAttemptId` has no FK/relation | Referential-integrity gap; stale or misspelled attempt IDs can be stored. It is nullable and existing/legacy writes may have arbitrary values. | No FK added: target data orphan count and retention semantics cannot be established from a disposable DB. Database owner/application owner must decide whether attempts can be deleted independently, inspect existing values, and approve index/FK locking and delete behavior first. |
| Attendance-window timezone accepts arbitrary nonblank strings | SQL constraint defect only if intended to validate real IANA identifiers; invalid labels pass while blank labels fail. The candidate is now deferred and the active Prisma schema has no attendance-window fields. | Do not create a dynamic SQL check against `pg_timezone_names` or guess semantics. Before future activation, validate names with a maintained IANA-aware runtime and agree on alias/case semantics; add test coverage. |
| TrainingSession constraints/validation and lock duration | Operational risk. `ALTER TABLE ... ADD CHECK` takes a strong table lock and validates existing rows. No production-sized table or concurrent workload was available. | Schedule a quiet window, inspect table size/lock queues, and consider staged `NOT VALID` then `VALIDATE CONSTRAINT` in a separately reviewed migration if measured scale warrants it. The local lock test is not a duration estimate. |

### Migration and release gate classification

- **Fixed:** misleading “Reversible” rollback comment.
- **Verified locally:** ordered migration SQL, role-present and role-absent RLS/grants, synthetic existing attendance compatibility, window check behavior, lock wait and rollback data loss on disposable databases; Prisma schema validation.
- **Database-owner approval required:** target migration ledger/schema comparison; runtime role existence and privileges; backup and migration window; review of FK/index additions or deliberate deferral; destructive teardown prohibition/exception process; rollback/forward-recovery decision.
- **Institutional approval required:** retention, deletion and use policy for consent, biometric templates, verification attempts and correction history. No biometric gate was changed.
- **Blocks applying to staging:** no owner approval/evidence of target schema and role, no approved backup/maintenance plan, and no target migration-ledger inspection. The deferred 12/10 candidate is explicitly excluded from the current release.
- **Blocks PR publication:** reviewers must include the fail-fast preflight, corrected destructive rollback warning, and explicit manifest. The 12/1 rollback remains present but is not an ordinary rollback procedure.

No staging/production databases were accessed or altered. The database rehearsal used synthetic people and one synthetic attendance row only. No model inference or biometric sample was used.

## Phase 4.14 — Current release manifest and preflight

### Current release migration manifest

Active `prisma migrate deploy` path, in timestamp order:

| Migration | Current release handling |
|---|---|
| `20261107000000_init_baseline` | Existing history prerequisite; verify recorded as successfully applied on the target. Never replay against a populated schema. |
| `20261116000000_cadet_performance_analytics` | Existing history prerequisite; verify recorded as successfully applied. |
| `20261116010000_auth_session_hardening` | Existing history prerequisite; verify recorded as successfully applied. |
| `20261128120000_staging_trusted_devices` | Existing history prerequisite; verify recorded as successfully applied. |
| `20261201123000_face_attendance_and_consent_lifecycle` | **Included feature migration.** Apply only if target ledger shows it pending and all preflight checks pass. |
| `20261201140000_registration_requested_platoon` | Existing later history; if pending on the target, Prisma applies it after the lifecycle migration in timestamp order. Verify ledger and schema first. |
| `20261202100000_authoritative_cadet_category` | Existing later history; if pending on the target, Prisma applies it after the preceding entries in timestamp order. Verify ledger and schema first. |
| `20261210120000_training_session_attendance_window` | **Deferred / excluded.** SQL is preserved under `backend/prisma/deferred-migrations/`, outside Prisma's active discovery path. The unused fields are removed from current `schema.prisma`. |

Do not manually run only one SQL file or copy the deferred candidate into `prisma/migrations`. Review `prisma migrate status` against the approved target identity. The proposed `npm run prisma:deploy:biometric` command runs the preflight, `prisma migrate deploy`, then the postflight; it refuses mismatched database/owner, missing or privileged runtime role, missing migration history, wrong ownership, incomplete policies/grants, or public-role privileges. It does not create roles or print connection strings.

### Preflight inputs and checks

Set these only in the approved release job's secret/environment configuration; do not paste or log connection URLs:

- `DIRECT_URL` (preferred) or `DATABASE_URL`: direct migration connection.
- `BIOMETRIC_MIGRATION_EXPECTED_DATABASE`: exact database name approved by the database owner.
- `BIOMETRIC_MIGRATION_EXPECTED_HOST`: exact hostname of the approved database endpoint, to distinguish environments that reuse a database name such as `postgres`.
- `BIOMETRIC_MIGRATION_EXPECTED_OWNER`: exact migration principal expected to own the affected tables.

The `before` mode checks the exact connection hostname and database/principal identity, database/schema access, ownership of `User`, `TrainingSession` and `TrainingAttendance`, the successfully applied four-migration prerequisite history, and existence of a non-superuser/non-privileged `ncc_app_runtime`. It rejects partial schemas and inconsistent migration ordering. If the lifecycle migration is already recorded as applied, it validates postconditions to make retries idempotent.

The `after` mode verifies that the lifecycle migration is recorded as successful; the four new tables are owned by the approved migration owner with RLS enabled; each has the expected `ncc_app_runtime_all` policy; the runtime role has exactly the needed effective CRUD grants and no schema-create or extra table privileges; and `anon`/`authenticated` have no table privileges when those roles exist. It never emits a password, URL, certificate or raw database error detail.

### Database-owner approval and staging execution checklist

1. **Approve target identity:** record provider/project, environment, region, database name/identifier and expected migration principal in the change ticket. Do not include passwords.
2. **Inspect migration ledger:** run `prisma migrate status` against the approved direct endpoint; confirm the four prerequisite migration IDs are successful, no later migration is recorded before the lifecycle migration, and no failed/rolled-back row is unresolved. Compare the actual catalog to expected schema.
3. **Verify role:** confirm `ncc_app_runtime` exists, is not elevated, and is the intended backend runtime role. Do not create it through the release command. Grant approval and credential ownership must be handled by the database owner separately.
4. **Verify backup/restore:** take an approved backup or point-in-time recovery marker. Confirm the owner can restore it and record the recovery contact and decision authority. A backup is not a substitute for rollback approval.
5. **Approve maintenance window:** schedule a quiet period. Review `TrainingSession` size and active workload; observe `pg_stat_activity`, locks and queue depth before and during DDL. Set a release abort threshold for lock waiting; do not terminate unrelated transactions automatically.
6. **Preflight:** supply the expected database and owner in the approved job, then run `npm run preflight:biometric-migrations -- before`. Stop on any nonzero exit; do not bypass it.
7. **Apply in timestamp order:** run `npm run prisma:deploy:biometric`. This invokes `prisma migrate deploy` over the active directory; the only feature migration expected to be newly pending is `20261201123000_face_attendance_and_consent_lifecycle`. If other migrations are pending, stop for owner review rather than assuming they are in scope.
8. **Postflight:** the command runs `after`; separately inspect the migration ledger and RLS/grant catalog under the owner-approved process. Run backend health and non-biometric schema smoke checks, then verify ordinary manual attendance persistence through the approved non-biometric test procedure. Do not open biometric gates.
9. **Application order:** only after postflight and API/schema compatibility review, proceed with the backend staging release; frontend follows the backend contract.

### Destructive rollback decision and recovery

The 12/1 `rollback.sql` is a **destructive teardown**. It destroys all rows in `BiometricConsent`, `BiometricEnrollment`, `BiometricVerificationAttempt` and `AttendanceCorrectionLog`; it also drops `TrainingAttendance.verificationAttemptId` and `correctionReason`, the session lease/pause/notes columns and index, and `User.wingCategory`. It does not reverse later migrations such as registration/category or any deferred window work. It must never be part of routine deployment rollback. Execution now requires the database owner to set `ncc.biometric_destructive_rollback_approved` to `I_ACKNOWLEDGE_PERMANENT_DATA_LOSS` in that session. This acknowledgement is an execution guard, not a substitute for written approval and a verified recovery plan.

Use requires a separate written database-owner decision explicitly naming the target, data-loss scope, verified backup, restore test and approving authority. Normal recovery is to roll application code back while retaining additive schema, or to roll forward with a reviewed compensating migration. If data corruption requires restoration, follow the approved point-in-time recovery procedure; do not run this teardown as a shortcut.

### Phase 4.14 disposition

- **Included:** the 12/1 lifecycle migration, conditional RLS/grants, and the fail-fast pre/postflight release command.
- **Deferred:** 12/10 attendance-window SQL; no application consumer, timezone semantics remain open, and locking impact is not characterized on target scale. Candidate is preserved outside active migrations; Prisma schema fields are removed for contract coherence.
- **Required database-owner approvals:** target identity/ledger, runtime role and role flags, table ownership and grants, backup/restore, maintenance/lock thresholds, pending-migration scope, and recovery plan.
- **Remaining technical blockers:** the database-owner must provide an approved target and role arrangement; the new preflight has only been exercised against disposable local data, not a shared database. The lifecycle RLS policy intentionally permits broad access to the backend runtime role and depends on keeping that credential server-side.
- **Institutional prerequisites:** biometric purpose/retention/deletion, model/PAD rights and policy publication remain pending. All gates remain closed.

### Phase 4.14 verification

- Disposable database: `ncc_preflight_a2d6e4` on loopback PostgreSQL 18.4. The role-missing and wrong-database checks exited nonzero with sanitized messages; with the temporary nonprivileged role, `before` and `after` preflights passed. A synthetic role-scoped consent insert/read succeeded, and a synthetic attendance row inserted before the biometric migration remained present.
- Retry database: `ncc_preflight_retry_2958be`; when the lifecycle migration was already recorded, both `before` (which runs postconditions for an already-applied migration) and `after` passed. It was dropped and verified absent, as was the temporary role.
- Rollback guard database: `ncc_rollback_guard_53e95c`; running teardown without the acknowledgement exited nonzero and left biometric tables intact. With the exact owner acknowledgement set in that same session, the teardown removed biometric tables while preserving the unrelated synthetic attendance row. The database was dropped and verified absent.
- Prisma engine database: `ncc_prisma_deploy_d85921`; `prisma migrate deploy` applied the seven active migrations in timestamp order, the real `_prisma_migrations` ledger contained those seven entries, the deferred attendance-window columns were absent, and postflight passed. Database and temporary runtime role were dropped and verified absent.
- Release-pipeline database: `ncc_release_pipeline_bb5cf4`; after applying/recording only the four existing prerequisite migrations and confirming the runtime-role-missing failure, `npm run prisma:deploy:biometric` passed preflight, applied the three pending migrations in order, passed postflight, and left exactly seven successful active ledger entries with no deferred attendance-window columns. Database and temporary runtime role were dropped and verified absent.
- Endpoint mismatch check: a deliberately wrong expected-host value exited nonzero before any connection attempt and printed no URL/credential details.
- Migration SQL rehearsal applied all seven active migration files in timestamp order. The 12/10 candidate was outside the active directory and was not applied in this phase.
- Cleanup: disposable database dropped and confirmed absent; temporary `ncc_app_runtime` role dropped and confirmed absent.
- Preflight ordering/negative cases used a synthetic `_prisma_migrations` fixture. The separate Prisma engine rehearsal used its real ledger. Neither run establishes the state of any shared database.
- Backend `npm run test:attendance-station`: **PASS, exit 0** (mocked/synthetic coverage; no inference).
- Prisma validation with command-scoped loopback placeholders: **PASS**; no connection made.
- Preflight script syntax and `package.json` parse: **PASS**.
- `git diff --check`: **PASS** for both worktrees.
- No hosted database or shared migration was tested. All biometric/provider/model/PAD/1:N gates remain closed.
