# AIT NCC Biometric Attendance — Release Handoff

**Review date:** 12 December 2026 (Asia/Kolkata)

**Status:** Local PR preparation only. No commit, push, merge, deployment, hosted database access, environment change, or biometric gate change was performed for this handoff.

## Executive summary

The local source contains the SFace/YuNet/MiniFASNet attendance implementation, the frontend station and self-enrollment work, the atomic private inference contract, private TLS/mTLS code, a legacy FaceAPI runtime boundary, tests, and operational documentation. The current branch commits still match the existing PR heads. The implementation under review is therefore in uncommitted and untracked working-tree changes; PR #58 and PR #59 do not yet contain it.

The software verification run for this handoff has passed frontend tests/build, backend build, Prisma validation, backend full and focused test runs, and `npm audit` including production-only audit. A prior Phase 4.7 report records a successful disposable-PostgreSQL SFace route integration run. No real YuNet/SFace/MiniFASNet inference, physical-camera recognition, or automatic attendance by a real person was performed or established here. Biometric, model, PAD, provider and 1:N policy gates remain closed.

**The public asset issue is resolved in the current frontend source:** Phase 4.10 removes all 14 historical FaceAPI model files from the frontend worktree and stages their Git deletions. Exact-name ignore rules and a no-model build test prevent ordinary reintroduction. Historical metadata remains documented. A separate decision about prior Git history, old deployments/CDN/browser caches and external clones remains open. The private Render service, real hostname, certificates/secrets, approved model artifacts and institutional 1:N policy are also not ready.

## 1. Worktree inventory

Both local branches are cleanly based on their tracked remote branch tips, but have uncommitted changes. No local commit is ahead of the corresponding tracked upstream ref.

| Worktree | Branch | HEAD | Upstream ref | Dirty status |
|---|---|---|---|---|
| Frontend — `/Users/syedabrarahmed/.codex/worktrees/restore-attendance-station-frontend-20261210/AIT_NCC` | `codex/restore-attendance-station-frontend-20261210` | `ff6d985f15a7fccdd8eeb40631a8cbc49fc10877` | same branch/ref and SHA | 14 modified tracked paths; 17 untracked files |
| Backend — `/Users/syedabrarahmed/.codex/worktrees/restore-attendance-station-backend-20261210/AIT_NCC` | `codex/restore-attendance-station-backend-20261210` | `fb378f9dbe1b5612c9c3d832d1ca662865d1f7df` | same branch/ref and SHA | 26 modified/deleted tracked paths; 77 untracked files at initial inventory (78 now, including this handoff document) |

`git diff --stat` at inventory time:

- Frontend: 14 tracked paths, 642 insertions and 245 deletions.
- Backend: 26 tracked paths, 2,066 insertions and 1,063 deletions. This includes the deletion of `face-service/tests/test_gallery_store.py`.
- Untracked files are not counted in either diff stat.

### Frontend modified tracked files

```text
frontend/package-lock.json
frontend/package.json
frontend/scripts/generate-redirects.cjs
frontend/securityHeaders.test.mjs
frontend/src/components/attendance/CircularFaceScanner.tsx
frontend/src/components/attendance/FaceAttendanceModal.tsx
frontend/src/components/attendance/FaceEnrollmentModal.tsx
frontend/src/components/shells/CadetProfileView.tsx
frontend/src/components/shells/RoleShellView.tsx
frontend/src/styles/index.css
frontend/src/utils/apiBaseUrl.test.mjs
frontend/tests/attendance-station.test.mjs
frontend/tests/biometric-availability.test.mjs
frontend/tests/shared-mock-scanner.test.mjs
```

### Frontend untracked files

```text
frontend/src/components/shells/BiometricConsentPanel.tsx
frontend/src/components/shells/CadetBiometricEnrollment.tsx
frontend/src/utils/attendanceRosterMessage.d.mts
frontend/src/utils/attendanceRosterMessage.mjs
frontend/src/utils/attendanceSessionNavigation.d.mts
frontend/src/utils/attendanceSessionNavigation.mjs
frontend/src/utils/automaticAttendanceConfirmation.d.mts
frontend/src/utils/automaticAttendanceConfirmation.mjs
frontend/src/utils/biometricConsentApi.d.mts
frontend/src/utils/biometricConsentApi.mjs
frontend/src/utils/biometricEnrollmentApi.d.mts
frontend/src/utils/biometricEnrollmentApi.mjs
frontend/src/utils/sfaceEnrollmentReadiness.d.mts
frontend/src/utils/sfaceEnrollmentReadiness.mjs
frontend/tests/biometric-consent.test.mjs
frontend/tests/biometric-enrollment.test.mjs
frontend/tests/sface-enrollment-readiness.test.mjs
```

### Backend modified/deleted tracked files

```text
backend/package-lock.json
backend/package.json
backend/src/__tests__/attendance-biometric-write-guard.test.ts
backend/src/__tests__/attendance-eligible-cadets.test.ts
backend/src/__tests__/biometric-local-volunteer.test.ts
backend/src/__tests__/biometric-route-clearance.test.ts
backend/src/__tests__/biometric-security.test.ts
backend/src/__tests__/face-attendance-workflow.test.ts
backend/src/controllers/attendance.controller.ts
backend/src/controllers/attendanceLifecycle.controller.ts
backend/src/controllers/biometricConsent.controller.ts
backend/src/controllers/biometricVolunteer.controller.ts
backend/src/routes/attendance.routes.ts
backend/src/routes/biometric.routes.ts
backend/src/services/biometricConsentPolicy.service.ts
backend/src/services/biometricCrypto.service.ts
backend/src/services/biometricRuntimePolicy.service.ts
backend/src/services/localFaceService.client.ts
face-service/README.md
face-service/app/config.py
face-service/app/face_pipeline.py
face-service/app/gallery.py
face-service/app/main.py
face-service/app/schemas.py
face-service/tests/test_gallery_store.py (deleted)
face-service/tests/test_safety_contract.py
```

### Backend untracked files

```text
backend/legacy-faceapi-runtime/Dockerfile
backend/legacy-faceapi-runtime/README.md
backend/legacy-faceapi-runtime/SECURITY.md
backend/legacy-faceapi-runtime/model-assets.json
backend/legacy-faceapi-runtime/package-lock.json
backend/legacy-faceapi-runtime/package.json
backend/legacy-faceapi-runtime/src/biometricDescriptor.ts
backend/legacy-faceapi-runtime/src/faceApiRecognition.service.ts
backend/legacy-faceapi-runtime/src/runtime-config.mjs
backend/legacy-faceapi-runtime/src/runtime-policy.cjs
backend/legacy-faceapi-runtime/src/server.mjs
backend/legacy-faceapi-runtime/tests/face-api-recognition.test.ts
backend/legacy-faceapi-runtime/tests/runtime-isolation.test.mjs
backend/legacy-faceapi-runtime/tsconfig.json
backend/prisma/migrations/20261210120000_training_session_attendance_window/migration.sql
backend/src/__tests__/attendance-one-to-one-persistence.test.ts
backend/src/__tests__/biometric-enrollment-readiness-postgres.integration.test.ts
backend/src/__tests__/biometric-enrollment-readiness.test.ts
backend/src/__tests__/biometric-full-schema.integration.test.ts
backend/src/__tests__/biometric-lifecycle-lock.test.ts
backend/src/__tests__/biometric-one-to-one-binding.test.ts
backend/src/__tests__/biometric-one-to-one-controller.test.ts
backend/src/__tests__/biometric-postgres-concurrency.integration.test.ts
backend/src/__tests__/biometric-postgres-persistence.integration.test.ts
backend/src/__tests__/biometric-private-mtls.integration.test.ts
backend/src/__tests__/biometric-private-runtime.test.ts
backend/src/__tests__/biometric-roster-full-schema.integration.test.ts
backend/src/__tests__/biometric-roster-identification.test.ts
backend/src/__tests__/biometric-self-enrollment.test.ts
backend/src/__tests__/biometric-sface-postgres.integration.test.ts
backend/src/__tests__/biometric-sface-provider.test.ts
backend/src/__tests__/biometric-sface-route-postgres.integration.test.ts
backend/src/__tests__/legacy-runtime-isolation.test.ts
backend/src/__tests__/local-face-service-one-to-one.test.ts
backend/src/__tests__/selected-cadet-one-to-one.test.ts
backend/src/controllers/biometricEnrollmentReadiness.controller.ts
backend/src/controllers/biometricOneToOne.controller.ts
backend/src/controllers/biometricRosterIdentification.controller.ts
backend/src/services/biometricEnrollmentPersistence.service.ts
backend/src/services/biometricEnrollmentReadiness.service.ts
backend/src/services/biometricEnrollmentValidation.service.ts
backend/src/services/biometricFaceApiRosterTemplates.service.ts
backend/src/services/biometricLifecycleLock.service.ts
backend/src/services/biometricOneToOneConsensus.service.ts
backend/src/services/biometricRosterIdentification.service.ts
backend/src/services/biometricSFaceRosterTemplates.service.ts
backend/src/services/biometricSelectedCadetVerification.service.ts
backend/src/services/legacyFaceApiMetadata.service.ts
backend/src/services/privateFaceServiceTls.client.ts
backend/src/services/sfaceRecognition.service.ts
docs/biometric-attendance-deployment-architecture.md
docs/biometric-clearance/1n-institutional-policy-draft.md
docs/biometric-clearance/local-volunteer-test-procedure.md
docs/biometric-clearance/model-evaluation-protocol.md
docs/biometric-clearance/model-provenance-register.md
docs/biometric-clearance/release-gates.md
docs/biometric-implementation-status.md
docs/biometric-model-clearance.md
docs/biometric-private-deployment-preflight.md
docs/biometric-private-mtls-operations.md
docs/biometric-private-network-compatibility.md
docs/biometric-tensorflow-dependency-security-review.md
docs/face-attendance-test-report.md
docs/local-face-attendance-setup.md
docs/security/backend-npm-audit-2026-12-11-after.json
docs/security/backend-npm-audit-2026-12-11.json
docs/security/backend-npm-audit-2026-12-11.md
face-service/Dockerfile.private
face-service/app/client_identity.py
face-service/app/model_identity.py
face-service/app/private_server.py
face-service/compose.local.yaml
face-service/render.private.template.yaml
face-service/tests/test_atomic_roster_contract.py
face-service/tests/test_one_to_one_contract.py
face-service/tests/test_pinned_model_contract.py
face-service/tests/test_private_hosted_contract.py
```

### Unrelated work, generated artifacts and sensitive-file scan

The changed paths are concentrated in biometric attendance, its tests, private inference, TLS, dependency isolation and related documentation. No unrelated module change was positively identified from the status inventory; reviewers should still inspect the full diff before staging.

The frontend build generated `frontend/dist` output locally; it is build output, not a staged change. No SQLite/PostgreSQL database dump was found in either worktree. No private key or key bundle was found. A tracked `backend/prisma/certs/supabase-root-ca.pem` is a public CA certificate, not a private key; confirm that its use and provenance remain appropriate, but do not treat it as a secret key.

**Phase 4.10 asset disposition:** the 14 historical FaceAPI files formerly tracked under `frontend/public/models` (13,527,280 bytes total; 13,447,550 bytes of weight binaries) are removed from the dedicated frontend source tree and staged for Git deletion. Their individual sizes, hashes and rights/provenance evidence remain in `docs/biometric-public-model-assets-review.md`. The new frontend `.gitignore` names only those 14 files, and the service worker no longer treats `/models/` as cacheable static content; it advances to cache v3 to evict the previous cache. Current frontend SFace enrollment, CircularFaceScanner and manual attendance do not depend on them. Earlier Git history and any prior public deployments/caches are unchanged and require a separate retention/exposure decision. No database records were changed.

The backend worktree’s separate historical frontend snapshot had its duplicate 14 model files removed in Phase 4.10B; legacy FaceAPI source references remain in that stale snapshot. The backend production Dockerfile copies only backend manifests, Prisma, source, generated build output, and Prisma assets; it does not copy that embedded frontend tree. Build the Netlify frontend from the dedicated frontend worktree, not the backend checkout.

### Phase 4.10 working-tree delta

Frontend PR #58 worktree: the 14 deletions below are staged at the user's direction; all prior dirty work remains. `frontend/.gitignore` and `frontend/tests/public-model-assets.test.mjs` are new, and `frontend/public/sw.js` is additionally modified.

```text
frontend/public/models/age_gender_model-weights_manifest.json
frontend/public/models/age_gender_model.bin
frontend/public/models/face_expression_model-weights_manifest.json
frontend/public/models/face_expression_model.bin
frontend/public/models/face_landmark_68_model-weights_manifest.json
frontend/public/models/face_landmark_68_model.bin
frontend/public/models/face_landmark_68_tiny_model-weights_manifest.json
frontend/public/models/face_landmark_68_tiny_model.bin
frontend/public/models/face_recognition_model-weights_manifest.json
frontend/public/models/face_recognition_model.bin
frontend/public/models/ssd_mobilenetv1_model-weights_manifest.json
frontend/public/models/ssd_mobilenetv1_model.bin
frontend/public/models/tiny_face_detector_model-weights_manifest.json
frontend/public/models/tiny_face_detector_model.bin
```

The frontend PR #58 worktree has the Phase 4.10A deletions. The backend PR #59 worktree now has the same 14 duplicate deletions, with its own exact-name `frontend/.gitignore` rules. The metadata and checksums remain in the public-model review document. No database records changed. Backend `npm test` and `npm run build` passed after Phase 4.10B; the Dockerfile was inspected and its context excludes the embedded frontend rather than rebuilt.

`face-service/models/` contains ignored local MiniFASNet ONNX files and a download manifest (and ignored source checkpoint files are also present). They are not tracked by Git and must not be included in a source publication. The private Render template points at a runtime model directory and leaves model clearance false; the image/template must be checked to ensure model files are only supplied through an approved read-only artifact mount after clearance. No actual model inference was run for this release review.

## 2. Architecture review

The current implementation is intended to provide this path:

1. Cadet-controlled `ATTENDANCE_1_TO_N` consent and withdrawal via the biometric routes and consent lifecycle.
2. Five-frame enrollment through the subject-authenticated enrollment route. The backend validates frames/provider/policy, obtains the server-side descriptor, encrypts the template, binds provider/model/format metadata, and blocks active-enrollment overwrite.
3. Readiness status from `biometricEnrollmentReadiness.controller.ts` and `.service.ts`, scoped to authorized roster members; it returns readiness state without exposing template bytes or descriptors.
4. Senior and Platoon Senior start the same `CircularFaceScanner`; session creation/navigation and the separate manual attendance fallback are in `RoleShellView.tsx`.
5. The scanner sends fresh frames to the authenticated `POST /api/attendance/sessions/:sessionId/identify-and-mark` route. It does not select a cadet for each scan and does not use the legacy `/scan` route or selected-cadet 1:1 route for automatic identification.
6. The backend verifies operator/session/lease and derives eligible cadets from authoritative assignments, active status, current consent, and current SFace enrollment metadata. It decrypts only the scoped gallery and sends it with the frames in one atomic service request.
7. The Python service handles one request without retaining gallery state across requests and returns per-frame recognition/PAD evidence. The backend validates it, applies the scan-wide spoof veto and configured 2-of-3 matching consensus, then calls the canonical attendance writer.
8. The writer rechecks the session, operator lease, consent, enrollment/template binding and duplicate constraint transactionally. The frontend only shows the returned identity after committed attendance and resets for the next scan.

The automatic route is intended to have one canonical attendance-write path. Manual attendance remains separate. SFace templates are provider/model/descriptor bound; old FaceAPI data must not enter the SFace roster. The private health endpoint is separate from inference and should not initialize models.

These source paths have automated tests, but the report does not establish real model execution, an approved model artifact, camera capture to the inference runtime, or real attendance for a human subject. Static wiring and mocks are not operational clearance.

## 3. Review groups and recommended order

The existing worktree is not yet split into commits. These groups are a review map, not a claim that the paths are independent.

| Order | Review group | Key paths | Dependencies |
|---:|---|---|---|
| 1 | Data contract and lifecycle safety | `backend/prisma/migrations/20261210120000_training_session_attendance_window/migration.sql`; consent/enrollment controllers and services; lifecycle-lock service; related tests | Confirm migration/schema intent and data constraints before application integration review. |
| 2 | Atomic face-service contract | `face-service/app/{main.py,schemas.py,gallery.py,face_pipeline.py,config.py,client_identity.py,model_identity.py,private_server.py}` and service tests | Defines request/response contract used by backend client. Review bounded inputs, cleanup, PAD and identity handling. |
| 3 | Backend SFace persistence, readiness, route and writer | SFace template/enrollment/readiness/roster services, `biometricRosterIdentification.controller.ts`, `attendance.controller.ts`, attendance/biometric routes and integration tests | Depends on groups 1–2; verify server-derived roster and canonical writer bindings. |
| 4 | Frontend consent, enrollment and readiness | new `BiometricConsentPanel.tsx`, `CadetBiometricEnrollment.tsx`, `FaceEnrollmentModal.tsx`, profile and readiness API helpers/tests | Depends on backend consent/enrollment/readiness contracts. |
| 5 | Frontend station integration | `CircularFaceScanner.tsx`, `RoleShellView.tsx`, attendance API/confirmation helpers/tests | Depends on group 3 request/response contract; retain manual alternative. |
| 6 | Private hosted inference and mTLS | backend runtime/client/TLS files, Python `private_server.py`, identity validation, Render template and mTLS tests/docs | Requires a created private service, real internal hostname, certificates and staging secrets; none are available yet. |
| 7 | Legacy FaceAPI/TensorFlow isolation | `backend/legacy-faceapi-runtime/**`, dependency manifests, legacy isolation tests/docs | Must be reviewed with frontend public model assets; runtime isolation alone does not prevent those assets being served publicly. |
| 8 | Dependency/security and operational documents | package manifests/locks, `docs/security/**`, clearance and deployment docs | Review after implementation groups and resolve any mismatch with actual runtime state. |

### Suggested commit sequence

Keep commits in the separate feature branches and submit each branch only through its existing PR. For backend, review/commit schema and lifecycle groundwork first, then enrollment/readiness, then atomic inference plus route/writer integration, then private mTLS/runtime, then legacy isolation and dependency updates, then operational docs. For frontend, review consent and enrollment, readiness UI, session navigation/station integration, tests and styling. These sequences may need rebasing/reordering within each review because the current implementation is interdependent; do not create cross-branch commits.

Do not include the unrelated duplicate PR #60 in this sequence.

## 4. Existing PR status and local-versus-remote

- [PR #58](https://github.com/SYEDABRAR037/AIT_NCC/pull/58) is a draft frontend PR targeting `ncc-staging`. Its GitHub head is `ff6d985`; this equals the local branch HEAD. The dirty frontend work listed above is not in that commit and therefore is not in PR #58.
- [PR #59](https://github.com/SYEDABRAR037/AIT_NCC/pull/59) is a draft backend PR targeting `ncc-backend-staging`. Its GitHub head is `fb378f9`; this equals the local branch HEAD. The dirty backend work listed above is not in that commit and therefore is not in PR #59.
- Both PRs were open and had no reviews when checked for this handoff. No GitHub changes were made.
- PR #60 is a duplicate frontend PR targeting `main`; do not use it for the staging restoration. Keep it open/preserved until the owner chooses its disposition; do not close or delete it as part of this handoff.

## 5. Migration and deployment review

The local untracked migration `20261210120000_training_session_attendance_window` is additive and data-preserving. It adds nullable `TIMESTAMPTZ(6)` start/end columns and nullable `VARCHAR(64)` time-zone ID to `TrainingSession`, plus checks requiring start/end to be both null or ordered, and requiring a nonempty zone ID when a start time exists. It does not drop or rewrite data. It has no down migration. Review its intended semantics with the database owner before staging application; a rollback would require a separately reviewed data-aware migration if values have been written.

The tracked migration inventory has seven migrations; the new migration is untracked and would be the eighth after inclusion. Earlier disposable PostgreSQL verification applied the local migration history to a dedicated loopback database and then dropped the test database. No evidence of staging/production migration application was found or sought; no hosted database was accessed for this task.

The primary backend Dockerfile uses Node 22 multi-stage build/runtime. Its production dependency packaging had previously been checked to exclude `@tensorflow/tfjs-node` and `@vladmandic/face-api`. The legacy runtime is separate and disabled. The current backend `npm audit` and `npm audit --omit=dev` each returned zero advisories in this handoff run. These results are tied to the current lockfile and should be repeated immediately before release.

The Render inference file is a template only. It declares `type: pserv`, `region: singapore`, a paid `2c-4g` starting plan, `rootDir: face-service`, `dockerfilePath: Dockerfile.private`, and `FACE_SERVICE_MODE=private-hosted`. All IDs/fingerprints/service names are `REPLACE_*` placeholders; no actual internal hostname is known. It sets model and PAD artifact clearance false and does not configure a public URL or database credential. The production TLS certificate SAN must be generated after Render assigns the real internal hostname.

### Release blockers / prerequisites

1. Decide whether to request any Git-history or prior CDN/browser-cache cleanup. The files are removed from the current frontend source/build, but earlier commits and deployments are not rewritten or purged.
2. Obtain owner-approved 1:N privacy policy decisions: purpose, publication/version/hash, retention, deletion and backups, responsible contact, access, incident and grievance handling, and minor-participant safeguards. Keep the policy gate false until published and approved.
3. Obtain checkpoint/weight and training-data provenance/rights evidence for YuNet, SFace and both MiniFASNet artifacts. Code licenses alone are insufficient. Keep model/PAD/provider gates closed.
4. Review the separate legacy runtime's six reported npm vulnerabilities before any legacy runtime installation or operation; do not treat isolation as remediation of that runtime.
5. Create/approve a paid Singapore Render private service only after infrastructure approval; capture its actual internal hostname/port, issue staging-only server/client CA certificates and secret files, and verify client identity allow-list, TLS SAN and secret configuration. Do not reuse staging certificates or identities in production.
6. Review the additive migration and determine the approved staging migration procedure and rollback response before release. No migration has been applied by this task.
7. Conduct a security/privacy review of cryptographic key custody, request memory cleanup, logging, retention, backup deletion and incident process.
8. After all approvals, run real model/PAD evaluation, followed by an adult-volunteer physical-camera and database test. The approximate three-second target remains unmeasured.

## 6. Verification matrix

Results below distinguish commands executed during this handoff from reported Phase 4.7 evidence. A build, mock test or route fixture is not real biometric validation.

| Command/check | Result | Evidence/limitations |
|---|---|---|
| Frontend `node --test tests/*.test.mjs` | **PASS — 59 passed, 0 failed, 0 skipped** | Includes two public-asset exclusion tests plus station, mocked SFace API, enrollment/consent and camera lifecycle tests. No physical camera used. |
| Frontend `npm run build` | **PASS** | Vite build and Netlify redirect/header generation completed; `dist/models` absent and none of the 14 filenames appear in `dist`. |
| Local Vite preview requests for former model URLs | **No model served** | Preview returned HTTP 200 with `Content-Type: text/html` because of SPA fallback; response body was `index.html`, not a weight file. This is not claimed as HTTP 404. |
| Backend `env -u DATABASE_URL -u DIRECT_URL npm test` | **PASS** | Full package suite completed without inherited database URLs. Its full-schema integration is explicitly in test/mock mode and does not constitute the disposable PostgreSQL route test. The test logs include an intentionally synthetic audit sink error with rollback assertions passing. |
| Backend `npm run test:attendance-station && npm run test:biometric-private-mtls` | **PASS** | Focused attendance, lifecycle, binding, SFace mocked provider, readiness, legacy isolation, local runtime and mTLS/TLS integration tests. No real inference or Render connection. |
| Backend `env -u DATABASE_URL -u DIRECT_URL npm run build` | **PASS** | Prisma Client v6.19.3 generated; TypeScript build returned exit 0. Prisma emitted its existing deprecation warning for `package.json#prisma` config. |
| Prisma validation with database vars unset | **FAIL / expected tooling requirement** | `P1012`: Prisma schema uses `DIRECT_URL`; no database connection was made. |
| Prisma validation with dummy loopback URLs | **PASS** | `DATABASE_URL` and `DIRECT_URL` pointed to `127.0.0.1:5432/schema_validation_only`; `prisma validate` does not connect to the database. |
| `npm audit --json` | **PASS — 0 vulnerabilities** | 210 prod, 3 dev, 1 optional packages in report. |
| `npm audit --omit=dev --json` | **PASS — 0 vulnerabilities** | Same lockfile; no production advisories. |
| Frontend/backend `git diff --check` | **PASS** | Tracked and staged frontend diffs pass; newly added test and updated handoff documents checked separately for whitespace. |
| SFace PostgreSQL route integration — `npm run test:biometric-sface-route-postgres` | **PASS, reported Phase 4.7** | 20 synthetic scenarios against loopback PostgreSQL 18.4, database `ncc_biometric_test_phase47_20261212_0643`; database dropped and absence verified. Inference/PAD were mocked. This command was not rerun during Phase 4.8. |
| Docker primary-image verification | **PASS, reported Phase 4.7** | Production image was previously built and inspected; TensorFlow/FaceAPI were absent. Docker build was not repeated during this handoff. |
| Face-service full Python suite | **PASS, reported Phase 4.6** | 52 passed, 1 skipped. Current handoff did not rerun Python tests or build. |
| Actual YuNet/SFace/MiniFASNet inference | **NOT RUN** | Clearance gates remain closed. |
| Physical camera to successful attendance write | **NOT VERIFIED** | No camera scan or real participant data used. |
| Render private network/TLS connectivity | **NOT RUN** | No service exists and no Render service was contacted. |

## 7. Reviewers and publication sequence

Required review roles (assign named reviewers through the project owner; none are invented here):

- Backend maintainer: route authorization, transaction binding, error handling and canonical attendance path.
- Database/Prisma reviewer: migration semantics, schema drift, staging migration and rollback plan.
- Security reviewer: TLS/mTLS identity, secret-file handling, service authentication, private networking, audit results and legacy-runtime isolation.
- Institutional privacy/data owner: consent language, retention/deletion, access, minors, grievance and incident decisions.
- Model rights/evaluation owner: exact artifact provenance/license and approved acceptance/evaluation thresholds.
- NCC operations reviewer: Senior/Platoon Senior scope, session handling, manual fallback and operating procedure.

Recommended publication order after approval: review and update PR #59 backend groups first (database/lifecycle, backend routes/services, atomic Python service contract, private TLS/runtime, legacy isolation/dependencies, documentation); review PR #58 frontend consent/enrollment/readiness and scanner integration against the merged backend contract; verify the PR base branches remain `ncc-backend-staging` and `ncc-staging`; inspect each final diff; then proceed through the project’s separately approved staging release process. This document does not authorize commits, pushes, merges or deployment.

## 8. Staging deployment and rollback plan

### Staging prerequisites

1. Complete the source and model-asset review, including a disposition for public FaceAPI weights.
2. Obtain privacy policy and exact artifact-rights approval; keep biometric gates closed until formal release approval.
3. Confirm the migration is approved and staging backup/restore procedure exists. Apply only to the approved staging database by the database owner.
4. Provision the private service in the same Singapore Render workspace/environment as the backend, using the approved paid plan and private service type. Obtain actual hostname and port from Render.
5. Issue unique staging server and backend-client certificates. Validate SAN, client URI identity, certificate fingerprints, trusted CAs, permissions, expiry, rotation overlap and secret-file availability. Keep signing keys outside application services.
6. Configure only staging backend/private-service settings via the approved operator workflow; do not place secret values in Git, ordinary env vars, frontend configuration, logs or this report.
7. First verify only authenticated `/internal/health` over mTLS: DNS, TCP, TLS version, server SAN/CA, client certificate and identity, service secret, health contract, timeout/unavailable behavior, and no model/PAD loading. No inference request until explicitly cleared.
8. Deploy frontend/backend only through an approved staging release, with production services and gates unchanged. Test manual attendance independently.
9. After separately approved model, privacy and volunteer gates, run controlled real inference and camera-to-database validation. Measure accuracy/PAD/latency; do not infer a three-second result from mocks.

### Rollback

- Before deployment: stop the release; no rollback action is needed because this handoff made no history or infrastructure changes.
- Application rollback: restore the previous approved staging application revisions independently for frontend and backend; keep the private inference service unreachable or disabled. Preserve logs/audit records under the approved retention policy.
- Migration rollback: there is no down migration. If the additive fields have not been used, the database owner must still approve any compensating migration. If data exists, preserve it and roll application code forward or write a reviewed data-preserving migration; do not drop columns automatically.
- Certificate/identity incident: revoke/retire the affected staging identity, rotate the staging client/server certificates and service secret, and verify health-only mTLS before restoring service. Never reuse production identities.
- Any biometric gate remains closed during rollback and recovery unless the responsible owners separately approve reopening.

## Final assessment

The local source is organized into reviewable frontend and backend groups. The current frontend source no longer ships the historical FaceAPI files; historical Git/deployment retention remains an owner decision. PR #58 and PR #59 remain unchanged at their original commit heads and do not contain these changes. **This is not release-ready yet:** model rights, institutional policy, private-service configuration/certificates, staging migration approval, and genuine model/camera validation remain outstanding. The strongest warranted label is **PARTIALLY IMPLEMENTED — SOFTWARE INTEGRATION VERIFIED, LIVE BIOMETRIC ATTENDANCE NOT CLEARED**.

## Phase 4.11 — current PR preparation addendum (12 December 2026)

This addendum supersedes earlier working-tree counts and verification statements above where they differ. No history or remote changes were made.

### Current worktree and remote comparison

| PR | Branch / HEAD | Remote feature head | Base comparison | Staged | Unstaged tracked | Untracked |
|---|---|---|---:|---:|---:|---:|
| #58 frontend | `codex/restore-attendance-station-frontend-20261210` / `ff6d985f15a7fccdd8eeb40631a8cbc49fc10877` | same | `ncc-staging`: 1 local-only commit, 0 base-only | 14 deletions | 15 modified files | 19 files |
| #59 backend | `codex/restore-attendance-station-backend-20261210` / `fb378f9dbe1b5612c9c3d832d1ca662865d1f7df` | same | `ncc-backend-staging`: 3 local-only commits, 0 base-only | none | 26 paths (25 modified, 1 deleted) | 80 files |

The frontend staged paths are exactly the 14 historical FaceAPI asset deletions. In the backend worktree the same embedded snapshot deletions are now **unstaged local-only changes**; its untracked `frontend/.gitignore` is also excluded from #59. This preserves that work without duplicating frontend changes. GitHub currently shows both PRs as drafts with the bases and feature branches shown above; only committed snapshots are in the PRs, so dirty changes are not yet included. [PR #58](https://github.com/SYEDABRAR037/AIT_NCC/pull/58), [PR #59](https://github.com/SYEDABRAR037/AIT_NCC/pull/59).

### Exact PR #58 candidate inventory

```text
frontend/package-lock.json
frontend/package.json
frontend/public/sw.js
frontend/scripts/generate-redirects.cjs
frontend/securityHeaders.test.mjs
frontend/src/components/attendance/CircularFaceScanner.tsx
frontend/src/components/attendance/FaceAttendanceModal.tsx
frontend/src/components/attendance/FaceEnrollmentModal.tsx
frontend/src/components/shells/BiometricConsentPanel.tsx
frontend/src/components/shells/CadetBiometricEnrollment.tsx
frontend/src/components/shells/CadetProfileView.tsx
frontend/src/components/shells/RoleShellView.tsx
frontend/src/styles/index.css
frontend/src/utils/apiBaseUrl.test.mjs
frontend/src/utils/attendanceRosterMessage.d.mts
frontend/src/utils/attendanceRosterMessage.mjs
frontend/src/utils/attendanceSessionNavigation.d.mts
frontend/src/utils/attendanceSessionNavigation.mjs
frontend/src/utils/automaticAttendanceConfirmation.d.mts
frontend/src/utils/automaticAttendanceConfirmation.mjs
frontend/src/utils/biometricConsentApi.d.mts
frontend/src/utils/biometricConsentApi.mjs
frontend/src/utils/biometricEnrollmentApi.d.mts
frontend/src/utils/biometricEnrollmentApi.mjs
frontend/src/utils/sfaceEnrollmentReadiness.d.mts
frontend/src/utils/sfaceEnrollmentReadiness.mjs
frontend/tests/attendance-station.test.mjs
frontend/tests/biometric-availability.test.mjs
frontend/tests/biometric-consent.test.mjs
frontend/tests/biometric-enrollment.test.mjs
frontend/tests/public-model-assets.test.mjs
frontend/tests/sface-enrollment-readiness.test.mjs
frontend/tests/shared-mock-scanner.test.mjs
frontend/.gitignore
frontend/public/models/age_gender_model-weights_manifest.json [delete]
frontend/public/models/age_gender_model.bin [delete]
frontend/public/models/face_expression_model-weights_manifest.json [delete]
frontend/public/models/face_expression_model.bin [delete]
frontend/public/models/face_landmark_68_model-weights_manifest.json [delete]
frontend/public/models/face_landmark_68_model.bin [delete]
frontend/public/models/face_landmark_68_tiny_model-weights_manifest.json [delete]
frontend/public/models/face_landmark_68_tiny_model.bin [delete]
frontend/public/models/face_recognition_model-weights_manifest.json [delete]
frontend/public/models/face_recognition_model.bin [delete]
frontend/public/models/ssd_mobilenetv1_model-weights_manifest.json [delete]
frontend/public/models/ssd_mobilenetv1_model.bin [delete]
frontend/public/models/tiny_face_detector_model-weights_manifest.json [delete]
frontend/public/models/tiny_face_detector_model.bin [delete]
```

No other frontend source paths are proposed. The built `frontend/dist` is local generated output and is not tracked/proposed.

### Exact PR #59 candidate inventory

Include the following backend/face-service/docs paths. Exclude every `frontend/**` path from #59, especially the duplicated model deletions and `frontend/.gitignore`.

```text
backend/package-lock.json
backend/package.json
backend/src/__tests__/attendance-biometric-write-guard.test.ts
backend/src/__tests__/attendance-eligible-cadets.test.ts
backend/src/__tests__/biometric-local-volunteer.test.ts
backend/src/__tests__/biometric-route-clearance.test.ts
backend/src/__tests__/biometric-security.test.ts
backend/src/__tests__/face-attendance-workflow.test.ts
backend/src/controllers/attendance.controller.ts
backend/src/controllers/attendanceLifecycle.controller.ts
backend/src/controllers/biometricConsent.controller.ts
backend/src/controllers/biometricVolunteer.controller.ts
backend/src/routes/attendance.routes.ts
backend/src/routes/biometric.routes.ts
backend/src/services/biometricConsentPolicy.service.ts
backend/src/services/biometricCrypto.service.ts
backend/src/services/biometricRuntimePolicy.service.ts
backend/src/services/localFaceService.client.ts
face-service/README.md
face-service/app/config.py
face-service/app/face_pipeline.py
face-service/app/gallery.py
face-service/app/main.py
face-service/app/schemas.py
face-service/tests/test_gallery_store.py [delete]
face-service/tests/test_safety_contract.py
backend/legacy-faceapi-runtime/Dockerfile
backend/legacy-faceapi-runtime/README.md
backend/legacy-faceapi-runtime/SECURITY.md
backend/legacy-faceapi-runtime/model-assets.json
backend/legacy-faceapi-runtime/package-lock.json
backend/legacy-faceapi-runtime/package.json
backend/legacy-faceapi-runtime/src/biometricDescriptor.ts
backend/legacy-faceapi-runtime/src/faceApiRecognition.service.ts
backend/legacy-faceapi-runtime/src/runtime-config.mjs
backend/legacy-faceapi-runtime/src/runtime-policy.cjs
backend/legacy-faceapi-runtime/src/server.mjs
backend/legacy-faceapi-runtime/tests/face-api-recognition.test.ts
backend/legacy-faceapi-runtime/tests/runtime-isolation.test.mjs
backend/legacy-faceapi-runtime/tsconfig.json
backend/prisma/migrations/20261210120000_training_session_attendance_window/migration.sql
backend/src/__tests__/attendance-one-to-one-persistence.test.ts
backend/src/__tests__/biometric-enrollment-readiness-postgres.integration.test.ts
backend/src/__tests__/biometric-enrollment-readiness.test.ts
backend/src/__tests__/biometric-full-schema.integration.test.ts
backend/src/__tests__/biometric-lifecycle-lock.test.ts
backend/src/__tests__/biometric-one-to-one-binding.test.ts
backend/src/__tests__/biometric-one-to-one-controller.test.ts
backend/src/__tests__/biometric-postgres-concurrency.integration.test.ts
backend/src/__tests__/biometric-postgres-persistence.integration.test.ts
backend/src/__tests__/biometric-private-mtls.integration.test.ts
backend/src/__tests__/biometric-private-runtime.test.ts
backend/src/__tests__/biometric-roster-full-schema.integration.test.ts
backend/src/__tests__/biometric-roster-identification.test.ts
backend/src/__tests__/biometric-self-enrollment.test.ts
backend/src/__tests__/biometric-sface-postgres.integration.test.ts
backend/src/__tests__/biometric-sface-provider.test.ts
backend/src/__tests__/biometric-sface-route-postgres.integration.test.ts
backend/src/__tests__/legacy-runtime-isolation.test.ts
backend/src/__tests__/local-face-service-one-to-one.test.ts
backend/src/__tests__/selected-cadet-one-to-one.test.ts
backend/src/controllers/biometricEnrollmentReadiness.controller.ts
backend/src/controllers/biometricOneToOne.controller.ts
backend/src/controllers/biometricRosterIdentification.controller.ts
backend/src/services/biometricEnrollmentPersistence.service.ts
backend/src/services/biometricEnrollmentReadiness.service.ts
backend/src/services/biometricEnrollmentValidation.service.ts
backend/src/services/biometricFaceApiRosterTemplates.service.ts
backend/src/services/biometricLifecycleLock.service.ts
backend/src/services/biometricOneToOneConsensus.service.ts
backend/src/services/biometricRosterIdentification.service.ts
backend/src/services/biometricSFaceRosterTemplates.service.ts
backend/src/services/biometricSelectedCadetVerification.service.ts
backend/src/services/legacyFaceApiMetadata.service.ts
backend/src/services/privateFaceServiceTls.client.ts
backend/src/services/sfaceRecognition.service.ts
docs/biometric-attendance-deployment-architecture.md
docs/biometric-attendance-release-handoff.md
docs/biometric-clearance/1n-institutional-policy-draft.md
docs/biometric-clearance/local-volunteer-test-procedure.md
docs/biometric-clearance/model-evaluation-protocol.md
docs/biometric-clearance/model-provenance-register.md
docs/biometric-clearance/release-gates.md
docs/biometric-implementation-status.md
docs/biometric-model-clearance.md
docs/biometric-private-deployment-preflight.md
docs/biometric-private-mtls-operations.md
docs/biometric-private-network-compatibility.md
docs/biometric-public-model-assets-review.md
docs/biometric-tensorflow-dependency-security-review.md
docs/face-attendance-test-report.md
docs/local-face-attendance-setup.md
docs/security/backend-npm-audit-2026-12-11-after.json
docs/security/backend-npm-audit-2026-12-11.json
docs/security/backend-npm-audit-2026-12-11.md
face-service/Dockerfile.private
face-service/app/client_identity.py
face-service/app/model_identity.py
face-service/app/private_server.py
face-service/compose.local.yaml
face-service/render.private.template.yaml
face-service/tests/test_atomic_roster_contract.py
face-service/tests/test_one_to_one_contract.py
face-service/tests/test_pinned_model_contract.py
face-service/tests/test_private_hosted_contract.py
```

The selected-cadet 1:1 route/controller/services/tests are a distinct API family present in the backend candidate. Phase 4.12 resolves its scope as an optional independent endpoint; it is not the circular scanner route, which calls `identify-and-mark`. Keep that distinction explicit and leave the endpoint behind its closed provider gate. Preserve the backend-local embedded frontend deletions but do not include them in #59.

### Review group sequence and dependencies

1. Review the additive Prisma contract and consent/lifecycle locking; obtain database-owner approval for the migration before any deployment.
2. Review Python atomic inference schemas, bounded request handling, client identity and cleanup.
3. Review backend enrollment/readiness, server-derived roster, atomic client, route authorization and canonical transactional attendance writer.
4. Review private TLS/mTLS and deployment templates after the actual service hostname/certificates exist; this source does not configure Render.
5. Review legacy FaceAPI isolation, package changes and security audit.
6. Review backend docs/tests, then PR #58 consent/enrollment/readiness UI and scanner against the #59 API contract. Keep the PRs separate and target their current staging branches.

### Verification completed for Phase 4.11

| Command/check | Result | Limits |
|---|---|---|
| Frontend `node --test tests/*.test.mjs` | **PASS: 59 passed, 0 failed, 0 skipped** | Contract/unit tests; no physical-camera or inference verification. |
| Frontend `npm run build` | **PASS, exit 0** | TypeScript and production Vite build. |
| Backend `env -u DATABASE_URL -u DIRECT_URL npm test` | **PASS, exit 0** | Full script; no single aggregate count. Its roster full-schema test explicitly skipped database persistence because policy/provider gates remain closed. |
| Backend `env -u DATABASE_URL -u DIRECT_URL npm run build` | **PASS, exit 0** | Prisma Client generation plus TypeScript compilation. Existing Prisma package.json config deprecation warning remains. |
| Backend `npm audit --json` and `npm audit --omit=dev --json` | **PASS: 0 advisories each** | Audit result is point-in-time. |
| Backend `npm run test:biometric-private-mtls` | **PASS, exit 0** | Temporary test certificates and authenticated health only; no biometric route/model. |
| Prisma `validate` with dummy loopback DATABASE_URL/DIRECT_URL | **PASS, exit 0** | Schema validation only; no database connection. Initial call without URLs returned P1012 and did not connect. |
| Frontend/backend `git diff --check` | **PASS before this addendum** | Must rerun after the handoff document edit. |
| Backend `docker build -t ncc-backend-pr59-preflight:local .` | **PASS, exit 0** | Local image built; Docker reused cached layers; no deploy. |
| Image import check | **PASS** | `@tensorflow/tfjs-node` and `@vladmandic/face-api` resolve as absent. The Dockerfile copies backend files only. |
| PostgreSQL SFace route integration | **Prior Phase 4.7 evidence; NOT rerun now** | Earlier report records 20 synthetic cases on local PostgreSQL 18.4, database `ncc_biometric_test_phase47_20261212_0643`, teardown verified. Mocked inference/PAD. |
| Migration application/hosted DB | **NOT RUN** | No migration command or hosted DB access in this phase; migration remains untracked and needs owner review. |
| Real model/PAD inference or camera attendance | **NOT RUN / NOT VERIFIED** | No real frames or cadet data; all gates remain closed. |

### Artifact and gate review

No PR candidate secret/private key, database dump or local database file was identified. The mTLS test generates throwaway certificates in a temporary directory and removes them during teardown; a source scan finds only that test fixture. `.env.example` is a template, not an active environment file. The backend embedded frontend snapshot has no `frontend/public/models` files on disk; its duplicate removals remain local and are excluded from PR #59. Ignored local face-service model artifacts are not tracked and must not enter source publication. `BIOMETRIC_1_TO_N_POLICY_PUBLISHED` remains false and model/provider/PAD values in the private template remain false.

### Remaining release gates, review checklist and rollback

- [ ] Select only the file lists above when assembling each PR; inspect staged and unstaged diffs separately and check ignored/generated files and secrets.
- [ ] Have database owner review the additive migration. It was not applied; no staging/production database was accessed.
- [x] Scope decision: keep the separate selected-cadet 1:1 endpoint as optional independent functionality, behind closed gates; keep the automatic scanner on 1:N `identify-and-mark`.
- [ ] Re-run the dedicated disposable PostgreSQL route test on the final PR candidate. The cited Phase 4.7 run is historical evidence, not a fresh release-candidate test.
- [ ] Obtain institutional 1:N policy, retention/deletion/contact, model/PAD rights and evaluation approvals before opening any biometric gate.
- [ ] Provision the private service and actual hostname, staging certificates/secrets and network configuration only through a separately approved deployment task; none exist or were tested here.
- [ ] After clearance only, run controlled consenting-adult model/camera-to-database validation and measure accuracy, PAD and latency.

Suggested commit grouping, only after review: backend (1) schema/lifecycle and consent, (2) enrollment/readiness, (3) atomic Python contract plus backend route/writer, (4) TLS/mTLS, (5) legacy runtime isolation and dependency changes, (6) docs/tests; frontend (1) consent/enrollment, (2) readiness, (3) Senior/Platoon Senior station/session flow, (4) tests/cache/public model deletion. This phase made no commits or pushes. On an approved staging rollback, revert frontend and backend revisions independently, keep inference unreachable and gates closed. The additive schema migration has no down migration; any rollback must be a separately reviewed compensating migration and must not drop populated columns. Certificate incidents require staging-only identity retirement/rotation; never reuse production material.

**Phase 4.11 conclusion:** the local change sets are inventoried and the stated software checks passed within the limits above. They remain dirty and unpublished. The warranted status remains **PARTIALLY IMPLEMENTED — SOFTWARE INTEGRATION VERIFIED, LIVE BIOMETRIC ATTENDANCE NOT CLEARED**.

## Phase 4.12 — 1:1 route scope and migration review

### Selected-cadet 1:1 decision: isolate as optional, independent functionality

The current production-facing scanner uses the automatic 1:N contract. In the frontend worktree, RoleShellView mounts CircularFaceScanner for the camera station, and automaticAttendanceConfirmation.mjs posts only to /api/attendance/sessions/:sessionId/identify-and-mark. A source search found no production frontend caller of /verify-1-to-1. The circular scanner test also asserts that it does not use that endpoint.

The selected-cadet route nevertheless exists independently in backend code, so removing it as “unused” would be premature:

1. attendance.routes.ts registers POST /sessions/:sessionId/verify-1-to-1 behind scanner-role authorization, denyUnclearedBiometricProvider and a three-JPEG multipart parser.
2. biometricOneToOne.controller.ts re-reads operator status, verifies active session/lease, assignment scope and session eligibility, then accepts an explicitly selected cadet ID. It calls verifySelectedCadetFace and sends the verified binding to the shared recordVerifiedBiometricAttendance canonical writer.
3. biometricSelectedCadetVerification.service.ts loads exactly one BiometricEnrollment, requires active enrollment and a subject-authored ATTENDANCE_1_TO_1 consent, and binds enrollment ID, consent ID and encrypted-template fingerprint.
4. localFaceService.client.ts decrypts and validates the selected SFace template and makes one request to the Python /verify-1-to-1 endpoint. Python request/response support is in face-service/app/main.py and schemas; tests cover the contract.
5. The route is fail-closed behind the same provider clearance middleware. It is not an independent attendance writer; successful verification calls the canonical writer used by the biometric route family.

No active dashboard, enrollment UI, consent UI or administrative path calls this selected-cadet endpoint. The current SFace self-enrollment and staff-assisted enrollment use ATTENDANCE_1_TO_N consent and server-side five-frame SFace processing. They do not create a template bound to ATTENDANCE_1_TO_1 consent, which the selected-cadet service specifically requires. The route is therefore not required for the current automatic 1:N workflow and does not presently form a complete frontend-to-enrollment-to-verification user path.

That earlier source review described UI paths that have since been removed from the current frontend worktree. In the Phase 4.13 audit, `FaceAttendanceModal` is only the separately opened manual roster, `FaceEnrollmentModal` is the gated five-frame SFace enrollment flow, and the cadet profile uses the authenticated SFace enrollment API. No active Senior, Platoon Senior or Admin dashboard control calls `/verify-face`, submits a browser-generated descriptor, or loads FaceAPI model assets. The separate backend selected-cadet route remains present and gated; this does not justify reintroducing its retired legacy UI.

Recommendation: **isolate as an optional independent feature**. Keep the selected-cadet route and tests distinct from the 1:N scanner and unavailable while the provider/policy gates remain closed. Do not route the scanner through it. Because its route, consent-purpose support and tests are part of the current source diff, retain them in the backend candidate only as an explicitly separate optional API. If the owner decides PR #59 must contain only 1:N functionality, remove the route family in a separate reviewed scope change that also updates route registration, shared purpose/binding code and test scripts; do not omit only its controller files and leave broken imports/tests.

The exact route-family files are:

- backend/src/routes/attendance.routes.ts
- backend/src/controllers/biometricOneToOne.controller.ts
- backend/src/services/biometricSelectedCadetVerification.service.ts
- backend/src/services/biometricOneToOneConsensus.service.ts
- backend/src/services/localFaceService.client.ts
- backend/src/services/biometricLifecycleLock.service.ts
- backend/src/services/biometricConsentPolicy.service.ts
- backend/src/services/biometricCrypto.service.ts
- backend/src/controllers/attendance.controller.ts
- backend/src/controllers/biometricConsent.controller.ts
- backend/src/biometrics/providerTypes.ts and backend/src/biometrics/mockProvider.ts (shared provider contract, not dirty in this worktree)
- backend/src/__tests__/attendance-one-to-one-persistence.test.ts
- backend/src/__tests__/biometric-one-to-one-binding.test.ts
- backend/src/__tests__/biometric-one-to-one-controller.test.ts
- backend/src/__tests__/selected-cadet-one-to-one.test.ts
- backend/src/__tests__/local-face-service-one-to-one.test.ts
- backend/src/__tests__/biometric-full-schema.integration.test.ts
- backend/package.json (attendance-station test script)
- face-service/app/main.py and face-service/app/schemas.py (shared API source also implements the separate contract)
- face-service/tests/test_one_to_one_contract.py

Several listed files also implement 1:N or shared security/writer behavior and must not be removed wholesale.

### Migration decision and PR #59 scope

The full static migration assessment is in docs/biometric-attendance-migration-review.md. The PR #59 migration paths are the committed 12/1 lifecycle migration and rollback plus the untracked 12/10 attendance-window migration if deliberately included. Existing baseline/analytics/auth/trusted-device/platoon/category migrations remain ordered prerequisites, not new changes in the current feature diff.

Required database-owner approvals before staging:

- Confirm the migration ledger and target schema match the expected prior state; do not replay the baseline.
- Approve the 12/1 lifecycle tables/columns, FK delete behavior, RLS and runtime-role grants.
- Confirm ncc_app_runtime exists before the conditional policy/grant block or provide an approved role setup sequence.
- Review the destructive 12/1 rollback script; do not use it for ordinary application rollback.
- Approve 12/10 attendance-window field semantics and check constraints.
- Approve the disposable local full-history apply/write/cleanup evidence before any staging migration.
- Confirm no migration was applied to hosted databases. None was applied or checked against a database in this phase.

The exact backend PR #59 candidate inventory remains the Phase 4.11 list in this document, with docs/biometric-attendance-migration-review.md added. Keep all frontend-only paths excluded, including the backend worktree’s preserved duplicate model deletions and frontend/.gitignore. No source migration was edited in this phase.

### Phase 4.12 verification

Focused backend checks were run without database URLs or migrations:

- Backend `npm run test:attendance-station`: PASS, exit 0 (script does not emit one aggregate case count); synthetic/mock tests only.
- Backend `npm run test:biometric-route-clearance`: PASS, exit 0; verifies closed-gate and remote-database fail-closed behavior.
- Prisma `npx prisma validate --schema prisma/schema.prisma` with dummy loopback DATABASE_URL and DIRECT_URL: PASS, exit 0; validation did not connect to a database. Prisma emitted the existing package.json Prisma config deprecation warning.
- `git diff --check` on both worktrees: PASS, exit 0 after documentation changes.

No PostgreSQL connection, migration apply, biometric inference, camera scan, staging access or gate change was performed during Phase 4.12. Phase 4.13 separately performed only disposable loopback PostgreSQL migration rehearsal; it did not run biometric inference or a camera scan.

## Phase 4.13 — Migration safety and legacy frontend release blockers

### Migration review outcome

See [the migration review](biometric-attendance-migration-review.md) for the exact migration inventory and disposable PostgreSQL evidence. All eight local migration SQL files applied in timestamp order to synthetic disposable databases on loopback PostgreSQL 18.4. A synthetic pre-existing attendance row survived additive migration application. The `ncc_app_runtime`-absent case leaves RLS enabled with no runtime grant/policy; the present-role case created the expected four policies and 16 table privileges and passed a synthetic `SET ROLE` insert/read. Databases and the temporary role were dropped and absence verified.

The rollback SQL is still destructive, but its misleading “Reversible” header was corrected to warn that it drops biometric tables and lifecycle columns. It is a teardown only. Do not use it to roll back application code. The 12/10 checks reject invalid time ordering but accept a nonempty invalid IANA zone string. The migration also needs an explicit production lock and duration review; the synthetic contention test showed the ALTER waited on an `ACCESS SHARE` lock but does not predict a production duration.

### Legacy FaceAPI frontend audit

No reachable FaceAPI enrollment or verification controls were found in the current frontend source. `RoleShellView` exposes `CircularFaceScanner` and the separate manual roster. The scanner submits only the atomic `identify-and-mark` contract. The operator `FaceEnrollmentModal` and cadet profile enrollment component are the gated SFace five-frame flows; they do not create browser descriptors. Admin's enrollment action is informational availability, not a legacy enrollment action. No current UI calls `/verify-face` or loads `/models/` assets. The selected-cadet 1:1 backend route remains separate and was not removed. A new regression test in `frontend/tests/public-model-assets.test.mjs` protects this boundary.

### Phase 4.13 verification

- Frontend `node --test`: **63 passed, 0 failed, 0 skipped** after the new legacy-control assertion.
- Frontend `npm run build`: **PASS**.
- Backend `env -u DATABASE_URL -u DIRECT_URL npm test`: **PASS**; all configured suites completed. The `biometric-roster-full-schema.integration.test.ts` step explicitly skipped persistence because its provider/policy gates remain closed; it used no disposable database. Separate migration rehearsal used PostgreSQL as described above.
- Backend `env -u DATABASE_URL -u DIRECT_URL npm run build`: **PASS**.
- Backend Prisma validation with command-scoped dummy loopback URLs: **PASS**; no database connection was made by validation.
- `git diff --check` in both worktrees: **PASS**.
- An initial frontend assertion expected the retired `/volunteer/enroll` path; the actual current SFace API is `/api/biometric/enroll`. The assertion was corrected to the implementation's contract and the complete frontend suite then passed. No application behavior was changed by that correction.

### Remaining gates

- **Database owner approval before staging migration:** confirm existing migration ledger/schema, ensure `ncc_app_runtime` and its connection role are correctly provisioned, approve backups/maintenance/lock window and migration order, decide whether the untracked 12/10 migration is in PR #59, and approve a non-destructive forward-recovery approach. Assess missing FK indexes and `verificationAttemptId` integrity against actual production data and query plans before adding constraints/indexes.
- **Application owner decision:** define validation semantics for the timezone identifier before any code starts reading/writing the new window fields.
- **Institutional approval:** policy publication, retention/deletion, controller/contact and model/PAD rights remain pending. All biometric/provider/model/PAD/1:N gates remain closed.
- **Live validation:** actual model inference and camera-to-database attendance have not been performed.

No hosted database, service, environment variable, migration, biometric gate, or Git history was changed.

## Phase 4.14 — Backend migration release preparation

### Release manifest

- Active migration chain includes the existing baseline/analytics/auth/trusted-device history, the included `20261201123000_face_attendance_and_consent_lifecycle`, and the existing later registration/category migrations. The target migration ledger must be checked first; Prisma applies every pending active migration in timestamp order.
- Deferred `20261210120000_training_session_attendance_window` is preserved outside `backend/prisma/migrations` at `backend/prisma/deferred-migrations/20261210120000_training_session_attendance_window/`. It has no active consumer. Its three Prisma schema fields were removed so generated TrainingSession queries do not require columns omitted from this release.
- The 12/1 lifecycle migration is the feature migration intended for PR #59, subject to target-ledger review. The destructive rollback SQL remains in the repository for disposable teardown only; it is not the application rollback mechanism.

### Fail-fast migration gate

`backend/scripts/biometric-migration-preflight.cjs` provides `before` and `after` checks; `backend/package.json` exposes `preflight:biometric-migrations` and `prisma:deploy:biometric`. The deploy command sequences preflight → `prisma migrate deploy` → postflight. Preflight requires an exact expected DB name and migration owner, validates prior ledger order and table ownership, checks for a non-elevated `ncc_app_runtime`, and refuses partial/inconsistent migration state. Postflight validates table ownership, enabled RLS, exact policies, effective CRUD grants, and absence of table privileges for browser-facing database roles. It creates no roles and redacts connection/error details.

Required release variables are injected only by the approved release job: `DIRECT_URL` (or `DATABASE_URL`), `BIOMETRIC_MIGRATION_EXPECTED_DATABASE`, `BIOMETRIC_MIGRATION_EXPECTED_HOST`, and `BIOMETRIC_MIGRATION_EXPECTED_OWNER`. The expected host distinguishes environments that share a default database name. They were not changed in this phase. Run the command from the backend source/release workspace with Prisma CLI available; the production runtime image intentionally excludes release scripts and dev dependencies. Use the direct migration connection and do not echo it.

### Owner approval and execution order

1. Database owner documents target identity and expected migration owner; confirms the target ledger and actual schema match the expected state.
2. Owner verifies `ncc_app_runtime` exists and is non-privileged, and approves its CRUD grants and broad server-only RLS policy.
3. Owner confirms restorable backup/PITR point, restore test, maintenance window, table size, active lock queue, and abort thresholds.
4. Release job runs `npm run preflight:biometric-migrations -- before`; any failure stops the release.
5. Owner confirms all pending migrations are in the manifest. Then run `npm run prisma:deploy:biometric`; do not invoke the destructive rollback.
6. Run postflight/catalog checks and non-biometric health/manual-attendance smoke tests. Keep biometric gates closed.
7. Deploy backend only after database approval and postflight; publish the frontend after backend API compatibility review.

Recovery is application rollback while retaining additive schema, or an owner-approved forward migration. The 12/1 teardown needs separate written approval naming the target, data-loss scope and verified backup, plus the per-session SQL acknowledgement `SET ncc.biometric_destructive_rollback_approved = 'I_ACKNOWLEDGE_PERMANENT_DATA_LOSS';`. Without that setting the teardown script raises before changes. It destroys consent, enrollment, attempt and correction records, plus lifecycle columns described in the migration review.

### Phase 4.14 verification and release status

The preflight was exercised against disposable loopback PostgreSQL only. `ncc_preflight_a2d6e4` verified missing-role and wrong-database rejection, role-present `before`/`after` success, a synthetic runtime-role insert/read, and preservation of one pre-existing synthetic attendance row. A deliberately mismatched endpoint hostname failed before connecting and emitted no URL. `ncc_prisma_deploy_d85921` ran the actual Prisma migration engine: it applied the seven active migrations in timestamp order, recorded seven successful ledger rows, omitted the deferred attendance-window columns, and passed postflight. `ncc_release_pipeline_bb5cf4` exercised the packaged preflight → `prisma migrate deploy` → postflight command against a local ledger with the four prerequisites recorded: missing role failed closed, the runtime role passed, the three remaining migrations applied in order, and the deferred columns stayed absent. `ncc_preflight_retry_2958be` verified that a retry when the lifecycle migration is already recorded passes preflight/postconditions. `ncc_rollback_guard_53e95c` verified teardown refusal without the explicit acknowledgement and successful acknowledged teardown on synthetic rows. All disposable databases and temporary roles were removed and verified absent. No shared database was tested.

Verification: `npm run test:attendance-station` **PASS** (exit 0); Prisma validation **PASS** with command-scoped loopback placeholders; preflight JavaScript/package syntax **PASS**; `git diff --check` **PASS** for both worktrees. No biometric inference was run. Staging remains blocked on database-owner approval of target identity, actual ledger, role/grants, restore plan and lock window; institutional/model/PAD/1:N clearance remains separate and closed.

## Publication update — 12 December 2026

The backend-only implementation was published to the existing PR #59 branch `codex/restore-attendance-station-backend-20261210` in two commits: `f7cde3f` (gated SFace 1:N workflow) and `a224aea` (private inference and migration preflight). The PR remains open and draft, targeting `ncc-backend-staging`; it has not been merged. The PR description now records the change scope, tests, migration sequence, and outstanding gates.

The local verification run after this update passed `env -u DATABASE_URL -u DIRECT_URL npm test`, backend build, Prisma validation, primary `npm audit` (zero findings), the two SFace PostgreSQL integration suites on disposable loopback PostgreSQL 18.4, the health-only mTLS integration test, 44 selected Python contract tests, and `git diff --check`. The full-schema test deliberately skipped its persistence path because the actual biometric gates remain closed. Disposable database teardown was verified. No staging database was accessed and no shared migration was run.

Pushing the branch caused the repository's Vercel preview checks to complete successfully. This was an automatic PR preview; no staging or production application deployment was initiated. The repository has no GitHub Actions workflow for backend PR tests (the only workflow in this source branch is the authenticated backup workflow), so remote backend test CI is not configured; local test results above are the available evidence.

The separate legacy FaceAPI runtime remains disabled and its audit reports six unresolved advisories (one critical, three high, two moderate). It must not be built or deployed operationally. All biometric, provider, model, PAD, and 1:N policy gates remain closed.
