# Face attendance engineering test report

## Automated checks

Results recorded 2026-12-02. Backend tests use their explicit
`PURE_MOCK_TEST=true` isolation mode; none contacted a database or provider.

- `backend/npm test` — PASS; full configured backend mock/unit chain, including
  attendance leave reconciliation, session lifecycle, notification persistence,
  biometric fail-closed guards, and SW/SD report aggregation.
- `backend/npm run build` — PASS (`prisma generate && tsc`).
- `PRISMA_DONT_LOAD_DOTENV=1 ... npx prisma validate` — PASS. The command used
  loopback placeholder URLs for schema validation only; it did not connect.
- `frontend/npm run build` — PASS (`tsc -b`, Vite production build, redirects).
- `node --test` across all 10 frontend test files — PASS, 20 tests, including
  authentication routes, report export safety, NCC attendance utilities, and
  biometric unavailable-state checks.
- `face-service` pinned dependency install in a temporary `/tmp` virtualenv and
  `python -m unittest discover -s tests -v` — PASS, 9 synthetic safety and
  ephemeral-gallery tests.
- `git diff --check` — PASS.

No PostgreSQL integration test was run. The available loopback PostgreSQL
server is 18.4; the required isolated PostgreSQL 17 environment was unavailable.
No database was contacted and the new migration was not applied. The frontend
package has no `npm test` script; its documented Node-based tests were run.

These results establish code-level behavior and fail-closed controls only.
They do not establish real face detection, recognition, PAD/liveness, real-device
latency, or biometric attendance. Synthetic or `MOCK` tests are not evidence of
real recognition.

## Real-device acceptance checklist (not run)

Only after all artifact, privacy, institutional, and deployment gates are
approved, an authorized unit owner can run tests with consenting volunteers:

- [ ] Confirm each participant's informed, individual consent and withdrawal path.
- [ ] Enroll only approved volunteers; no cadet roster data is used without need.
- [ ] Verify camera permission granted/denied and camera disconnect handling.
- [ ] Test print, phone-screen, and prerecorded-video presentations.
- [ ] Test multiple faces, poor lighting, distance, and pose.
- [ ] Confirm an unenrolled person is rejected.
- [ ] Confirm repeated scans create one attendance record only.
- [ ] Confirm the attendance operator's current assignment scope is enforced.
- [ ] Pause/resume and close a session; verify camera tracks and temporary gallery stop.
- [ ] Stop the face service and confirm manual attendance still works.
- [ ] Refresh and verify persisted attendance/report results.
- [ ] Measure latency, false accepts, false rejects, APCER/BPCER, hardware, and
  test conditions; document limits without claiming universal spoof resistance.

This checklist is not evidence that any of those tests have run.
