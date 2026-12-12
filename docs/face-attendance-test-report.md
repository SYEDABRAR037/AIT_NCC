# AIT NCC face attendance verification report

**Date:** 11 December 2026
**Result:** PARTIALLY IMPLEMENTED — release gates remain closed

## Current software paths

- Cadet profile displays the subject's own `ATTENDANCE_1_TO_N` policy and status. A grant requires a checked acknowledgement of the exact published version/hash. Consent requests omit a subject ID; the backend binds consent to the authenticated cadet.
- The profile offers a guided five-frame self-enrollment experience only when the policy, current subject consent, and provider status are all confirmed. The browser sends only five JPEG files to `POST /api/biometric/enroll`; it sends no subject ID or descriptor. Camera acquisition is user-initiated, and capture buffers are cleared on cancel, submission outcome, or unmount.
- The authenticated endpoint reuses the FaceAPI/PAD enrollment pipeline, requires exactly five distinct bounded JPEGs, verifies the exact current 1:N consent version/hash, refuses an active enrollment replacement, and writes encrypted server-generated metadata in the existing lifecycle-lock transaction. Staff-assisted enrollment remains at `POST /api/attendance/biometrics/volunteer/enroll` and remains separately role/scope authorized.
- Withdrawal remains `DELETE /api/biometric/enrollment?purpose=ATTENDANCE_1_TO_N`; the cadet target is derived from authentication. Manual attendance remains independent.
- The existing automatic scanner calls only `POST /api/attendance/sessions/:sessionId/identify-and-mark`; it remains separate from the selected-cadet 1:1 endpoint and legacy `/scan` route.

## Fresh verification from the local PR worktrees

- Frontend `node --test tests/*.test.mjs *.test.mjs` — **49 passed, 0 failed, 0 skipped**. Includes consent, enrollment guards, multipart contract, camera lifecycle, mock scanner, attendance/manual fallback, and existing regressions.
- Frontend `npm run build` — **passed**; TypeScript and Vite production build completed.
- Backend `npm run build` — **passed**; Prisma Client 6.19.3 generated and TypeScript compiled.
- Backend `npm run test:attendance-station` — **passed**; scripted mocked/synthetic 1:1 binding, 1:N response/consensus, write guards, lifecycle, session/lease, local enrollment gates, and manual attendance cases.
- Backend `npm run test:biometric-self-enrollment` — **passed**; synthetic payload validation, auth-role rejection, client subject-ID rejection, staff consent rejection, and closed provider gate. No inference or database.
- Backend `npm run test:biometric-roster-full-schema` — **FaceAPI fixture/metadata assertions passed; PostgreSQL persistence scenarios explicitly skipped** because the privacy, model and provider release gates must remain closed. No flag or policy was changed.
- Backend `npm run test:biometric-route-clearance` and `npm run test:biometric-consent-lifecycle` — **passed**.
- Backend `npm test` — **passed**; all package-script suites completed, including the new self-enrollment and FaceAPI-fixture guard commands.
- `git diff --check` — **passed** in both worktrees.
- Production-only dependency verification — a clean temporary `npm ci --omit=dev` install and Node import check verified the pinned TensorFlow Node 4.22.0 and FaceAPI 1.7.15 packages are available as runtime dependencies. No model files were loaded and no inference ran.

## Full-schema database result and test-report correction

The earlier full-schema 1:N harness was not credible evidence: it fabricated `SFACE` metadata for the FaceAPI route and changed the unpublished 1:N policy at runtime. It has been replaced with a synthetic FaceAPI metadata/encryption contract check and an explicit skip for full-schema persistence. The previous statements claiming 13 full-schema 1:N route scenarios, seven route concurrency scenarios, or eight PostgreSQL lock scenarios passed are **withdrawn for this current implementation state**. Those claims are not supported by the current source/test command and must not be used as release evidence.

The loopback PostgreSQL service answered on port 5432, but no disposable database was created or used in this task. Consequently, there is **no current database-backed positive 1:N route/persistence result**. A successful route test would require opening the exact policy/provider/model/PAD gates, which this task explicitly forbids. The integration test is not included in `npm test` as a positive persistence test; the `test:biometric-roster-full-schema` script only checks the synthetic FaceAPI fixture and confirms the closed-gate skip.

## Real processing status

- FaceAPI inference: **not run**.
- PAD model inference: **not run**.
- Physical camera capture or adult-volunteer test: **not run**.
- Biometric attendance write from a real match: **not run**.
- Manual attendance: code remains independent; automated manual-attendance regression tests passed, but no live attendance record was created.
- `BIOMETRIC_1_TO_N_POLICY_PUBLISHED` remains `false`; no model/PAD/provider clearance setting was changed.

## Remaining blockers

1. Owner-approved publication of complete 1:N privacy terms: retention, deletion/backup handling, responsible contact and publication/effective date.
2. Checkpoint-specific weight/training-data rights and model/PAD evaluation approval.
3. Provider/model/PAD artifacts and runtime clearance before any real camera processing.
4. A fresh, separately consenting adult volunteer and disposable local database for a real local end-to-end test after the preceding gates are cleared.

The software now has a subject-owned enrollment path, but the complete workflow remains **PARTIALLY IMPLEMENTED** and not operational for biometric collection or attendance.
