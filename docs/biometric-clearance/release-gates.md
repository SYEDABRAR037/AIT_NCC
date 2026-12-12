# AIT NCC — Biometric Release Gate Checklist

**Current release decision: CLOSED — no real biometric enrollment, inference or attendance.**

| Gate | State | Evidence/action required |
|---|---|---|
| Project permission | Confirmed by project owner | This does not itself approve a published policy, a particular checkpoint, subject consent or an operational pilot. |
| Institutional 1:N notice and privacy terms | **PENDING** | Owner approval of purpose, optionality, retention, deletion/backups, controller/contact, access matrix, incident/grievance route, minors handling, publication date and fixed version/hash. |
| Individual consent | **PENDING per subject** | A separately consenting adult must grant from their own authenticated account against the exact published policy. No staff grant or inferred consent. |
| FaceAPI artifact rights | **PENDING** | Exact weight owner/license, source revision/training run, dataset provenance/rights, local institutional use, encrypted template storage, self-hosting, modification and redistribution. |
| MiniFASNet artifact rights | **PENDING** | Same checkpoint-specific questions for both PAD weights and ONNX conversions. |
| Security review | **PENDING final approval** | Review authenticated route, session-derived roster, operator lease, encryption/key custody, request size limits, memory clearing, logging, lifecycle locks, transaction binding, duplicate concurrency and manual fallback. |
| Recognition and PAD evaluation | **PENDING** | Approve pre-registered protocol and numeric acceptance criteria, then evaluate held-out adult volunteer data with confidence intervals; no real evaluation yet. |
| Camera-only lifecycle | **PARTIAL — local hardware camera access and stop were tested** | A temporary local-only page at `http://127.0.0.1:5186/` requested permission only after a click; Chrome exposed one local camera device and opened the preview, and Stop displayed “All active tracks were released” with preview off. No frames were extracted or sent. Only one device was available, so switching could not be tested. Permission denial/retry and page-unload cleanup remain untested. |
| Controlled local volunteer test | **BLOCKED until prior gates** | One separately consenting adult (not a cadet), disposable loopback PostgreSQL, local-only services, no raw-frame retention; follow the procedure in local-volunteer-test-procedure.md. |
| Hosted/provider release | **CLOSED** | No hosted feature flags, environment, services, database or deployment may be changed under this task. |

The application source has BIOMETRIC_1_TO_N_POLICY_PUBLISHED = false. Backend provider clearance remains guarded by code and environment/runtime checks; this checklist does not change any setting.

A complete release requires evidence for every applicable gate, owner-approved acceptance criteria, a fresh security review, and a separately approved controlled test. A successful build, mock, local camera preview or checksum is not biometric clearance.
