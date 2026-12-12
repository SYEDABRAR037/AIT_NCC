# AIT NCC biometric implementation status

**Status: PARTIALLY IMPLEMENTED — REAL PROCESSING BLOCKED**
**Review date: 11 December 2026**

**SFace 1:N restoration update (11 December 2026):** The single canonical
`/api/attendance/sessions/:sessionId/identify-and-mark` route and the existing
five-frame enrollment APIs are now wired to the pinned server-side YuNet/SFace
and dual-MiniFASNet service. Enrollment extracts normalized
`sface-float32-128-v1` descriptors and persists encrypted templates with exact
provider, model-version, format, subject-authored 1:N consent, and policy
version/hash metadata. Attendance loads only active SFace enrollments for the
server-derived eligible roster, builds a unique short-lived gallery per
request, and verifies all three frames against it. The service uses existing
cosine and ambiguity thresholds; no threshold was changed. Any
`SPOOF_SUSPECTED` frame vetoes the whole scan; otherwise two matching PAD-passed
observations are required. The backend passes the exact enrollment, consent,
provider and encrypted-template fingerprint binding to the existing canonical
attendance writer. Manual attendance remains independent. FaceAPI templates
are incompatible and are not reused or converted.

The UI, route and persistence wiring are code-complete for the gated SFace
path, but none of it is operational: the 1:N policy is unpublished, local
runtime and model/PAD clearance gates remain closed, and no real inference or
physical-camera attendance was performed. No database or real biometric data
was accessed in this update. The face-service runtime now checks files against
pinned source/converted hashes and refuses recognition if the separate PAD
clearance flag is absent. This does not create model or dataset rights.

**Model rights status (reviewed 10 December 2026):** YuNet `PENDING`; SFace
`PENDING`; MiniFASNetV2 `PENDING`; MiniFASNetV1SE `PENDING`. The pinned
repository licenses and checksums do not close checkpoint-specific weight,
training-data provenance, or intended-use questions. The owner has confirmed
institutional project permission; individual subject-authored consent remains
mandatory. The detailed artifact matrix, pinned revisions, hashes, source
links, and draft maintainer inquiries are in
[`biometric-model-clearance.md`](biometric-model-clearance.md). On 10 December,
no weights had been downloaded or run; see its dated 11 December update for
the PAD-only local conversion and synthetic smoke result.

## Current architecture

- Cadets can use the authenticated /api/biometric/policy, /status, /consent,
  and DELETE /enrollment lifecycle. The frontend requests the dedicated
  `ATTENDANCE_1_TO_N` policy and prevents submitting consent while
  `consentAvailable` is false.
- Consent is subject-authored: the cadet's identity is derived from the
  authenticated session and the frontend does not submit a subject ID. Staff
  cannot grant consent. 1:1 and 1:N are distinct purposes; old 1:1 grants are
  not reinterpreted as 1:N. The 1:N policy currently has a version/hash but is
  not published and the API returns `BIOMETRIC_POLICY_INCOMPLETE` for grant
  requests.
- Cadet self-enrollment is available at `POST /api/biometric/enroll`, using
  exactly five JPEG `frames` and no `cadetId`/`subjectCadetId` form field. The
  browser captures only after the policy acknowledgement was accepted, the
  backend reports the exact active subject consent, and provider clearance is
  ready. Current policy/provider/model/PAD gates are closed, so the camera
  cannot start in the present configuration. Staff-assisted enrollment
  remains at `POST /api/attendance/biometrics/volunteer/enroll`.
- Staff-assisted enrollment accepts one selected cadet ID and exactly five
  JPEG files at /api/attendance/biometrics/volunteer/enroll. The backend checks
  staff scope and subject-authored 1:N consent, creates descriptors on the
  server, encrypts templates with AES-256-GCM, and rejects an existing active
  enrollment rather than replacing it. The endpoint remains behind local and
  provider gates; 1:N enrollment is unavailable while the policy is unpublished.
- A separate selected-cadet 1:1 endpoint remains available as an isolated
  contract and is not called by the restored automatic scanner. It uses
  POST /api/attendance/sessions/:sessionId/verify-1-to-1 with cadetId,
  leaseToken, and three JPEG frames. The backend derives operator and session
  scope from authenticated server data, loads one cadet's template, and does
  not build a roster gallery. Verification creates an internal proof bound to
  the selected cadet, exact enrollment ID, consent-grant ID, and encrypted
  template fingerprint.
- Automatic roster attendance uses
  POST /api/attendance/sessions/:sessionId/identify-and-mark with leaseToken
  and exactly three frames; it accepts no browser cadet IDs, role or authorized
  list. Active enrollments are validated against current 1:N consent, subject,
  exact published policy version/hash, model name/version, SFace descriptor
  format, and `SERVER_VERIFIED` capture metadata. No browser receives the
  roster templates or embeddings. The temporary SFace gallery is sent only to
  the authenticated loopback face service. Any `SPOOF_SUSPECTED` frame vetoes
  the scan, otherwise two votes for one identity are required.
- Starting or resuming the automatic station does not preload a roster
  gallery. Local 1:N camera readiness is reported only after the backend's
  strict loopback-runtime check and the local face service's gated readiness
  response and backend SFace model/PAD gates. Hosted runtimes do not make this health request. The historical
  `/scan` endpoint is explicitly disabled because its old consent and
  verification semantics are not suitable for this 1:N pilot.
- The canonical attendance transaction revalidates operator role/scope,
  session and lease, enrollment, consent, and template fingerprint. It uses
  the existing attendance uniqueness constraint and writer. Manual attendance
  remains separate.
- Attendance, consent grants/withdrawals, and enrollment writes share explicit
  PostgreSQL row locks in a fixed order: subject User row, enrollment row,
  then the subject's attendance-purpose consent rows in ID order. This serializes
  mutation against the attendance write boundary without a schema change. The
  session counter update also conditionally rechecks session status, operator,
  lease token, and lease expiry; a failed comparison rolls back the transaction.
- Frontend PR #58 provides the authenticated 1:N consent panel, a
  subject-owned clearance-gated five-frame enrollment UI, and a hands-free scanner that calls
  only the new 1:N endpoint. It does not call either the old `/scan` gallery
  route or selected-cadet 1:1 endpoint. Success text uses the server-returned
  committed cadet record.

## Consent lifecycle

The 1:N notice describes roster comparison, collection, optional participation,
manual alternative, and withdrawal. It explicitly says retention period,
controller/contact, publication date, and deletion completion details remain
unapproved/unpublished. Backend consent binds the authenticated subject to the
exact 1:N policy version/hash when enabled. Withdrawal accepts an explicit
purpose and revokes/deletes the associated enrollment and legacy template rows.

## Privacy policy and pilot decisions still required

Do not invent these values. The project/privacy owner must document and approve
each item before any real biometric capture:

- **Retention:** explicit periods for encrypted templates, derived/audit data,
  and any temporary capture buffers; define when each clock starts and what
  legal/operational hold, if any, applies. The current notice/API has no fixed
  published retention period.
- **Deletion confirmation:** who executes and verifies deletion, how database
  backups/exports are handled, what completion evidence is returned to the
  subject, and the maximum deletion propagation time. Define whether any
  non-biometric audit record is retained and what it contains.
- **Controller and responsible personnel:** identify the data controller,
  privacy contact, operational custodian, authorized enrollment/attendance
  operators, and incident-response contact.
- **Published policy identity:** approve exact policy wording, version, and
  publication/effective date. The current policy does not establish a
  publication date; do not fabricate one.
- **Withdrawal procedure:** confirm the authenticated subject workflow,
  immediate verification block, enrollment invalidation/deletion behavior,
  handling of requests when the subject cannot log in, and user-facing
  confirmation. Withdrawal must remain effective before future verification.
- **Local pilot handling:** adult-only volunteer recruitment and consent
  script; manual alternative; local device/DB custody and access; isolation and
  backup policy; operator training; no raw-frame persistence/logging; incident
  response; deletion at test end; and confirmation that no volunteer is an NCC
  cadet. Institutional project permission is already confirmed and is not a
  substitute for this individual consent or these decisions.
- **Purpose/scope:** owner approval is required for attendance-only 1:N roster
  identification: which eligible identities may be compared, no secondary
  use, human/manual resolution for unknown or ambiguous results, and no adverse
  decision based solely on automation. Keep manual attendance available.

Do not collect real samples until the responsible owner records these
decisions and the subject-facing policy actually displays them.

## Release gates and current behavior

- Hosted runtime: denied by existing runtime and route guards.
- Provider/model policy API: reports disabled in hosted environments. The
  dedicated 1:N policy additionally reports `consentAvailable: false` until
  required privacy disclosures are published; both frontend and backend block
  consent/enrollment/scanning regardless of local demo flags. In an
  isolated local volunteer runtime it reports ready only when the face service
  itself reports local-only and PAD-ready, and the backend independently passes
  SFace model/PAD artifact clearance. The policy remains unpublished and model
  flags are not enabled, so readiness remains false.
- The SFace path binds model identity to the pinned YuNet, SFace and converted
  MiniFASNet artifact checksums. No YuNet/SFace inference was run because
  rights, weights and evaluation remain pending. MiniFASNet checkpoints and
  converted ONNX files exist only in ignored local storage; only synthetic
  arrays were used for a runtime-shape smoke. YuNet/SFace weights were not
  fetched in this update.
- Camera access in frontend: in the scanner, requested only after an explicit
  operator start action and 1:N policy/provider checks. Enrollment camera is
  gated on the selected cadet's active subject-authored 1:N consent and
  provider readiness. Current policy and model gates are negative, so neither
  camera processing path is currently reachable.
- Local integration: not run. No database was connected and no volunteer data
  was collected.
- Manual attendance remains available regardless of biometric state.

## Consensus policy

The selected-cadet and automatic roster paths reject the complete scan if any frame
is `SPOOF_SUSPECTED`. If no frame reports suspected spoof, at least two
PAD-passed matches for one identity are required. This is a policy choice in
code, not a claim of effective liveness detection. A spoof suspicion veto can
increase false rejects; passive PAD can miss attacks. The legacy `/scan` route
now returns a fail-closed compatibility response because it relied on 1:1
consent and did not enforce a whole-scan spoof veto. Only `/identify-and-mark`
is the automatic pilot contract, and it remains blocked by the unpublished
1:N policy and model/provider gates.

## Recognition and PAD evaluation readiness

No evaluation result is available. `face-service/scripts/evaluate.py` is an
exploratory gallery-oriented tool; it is not an owner-approved, held-out 1:N
operational evaluation. The thresholds currently in code (`MATCH_MIN` 0.45
and `PAD_LIVE_MIN` 0.70) are implementation settings, not validated acceptance
criteria. Do not lower or characterize them as adequate based on this review.

Before evaluation, the project owner must approve the protocol and acceptance
criteria. Proposed protocol (not a claim of passing targets):

1. **Pre-register scope and criteria:** state automatic 1:N roster identification,
   threat model, device and
   lighting envelope, allowed population, manual fallback, PAD veto policy,
   target error bounds, confidence level, minimum sample counts, latency
   budget, and stop rules. Owner approval is required; this report sets no
   passing threshold.
2. **Prevent leakage:** use separately consenting adult volunteers, disjoint
   development/validation/test subjects where feasible, and enrollment/probe
   images from distinct sessions. Unknown/impostor probes must never appear in
   enrollment. Freeze threshold selection on validation data before opening
   the test set. Report subject/session counts and exclusions.
3. **Recognition outcomes:** count genuine accepts/rejects (FNMR/FNIR/false
   rejects) and impostor/unknown false accepts (FMR/FAR), with numerator,
   denominator, ROC/DET and threshold. Stratify by approved camera, lighting,
   pose, distance and capture-session conditions. Report exact or Wilson
   confidence intervals; perform a prospective sample-size calculation from
   owner-approved error bounds rather than selecting an arbitrary N.
4. **PAD outcomes:** report bona-fide presentation classification error
   (BPCER) and attack presentation classification error (APCER) separately by
   attack instrument/category, with denominators and confidence intervals.
   Include flat and curved print attacks, screen replay across display types,
   brightness/resolution, and masks only if supported and in the approved
   threat model. Test camera-source injection/virtual-camera attacks as a
   separate system-security scenario; passive PAD scores alone do not prove
   camera authenticity or perfect liveness.
5. **Conditions and subjects:** use separate capture sessions and multiple
   intended camera devices and lighting settings; document pose, occlusion,
   glasses and failures. Any subgroup analysis must be privacy-approved,
   justified, adequately powered, and reported with uncertainty; do not make
   unsupported demographic fairness claims from a small pilot.
6. **Performance:** measure on the exact intended local hardware. Record model
   load/cold-start and warm end-to-end capture-to-decision latency, p50/p95 and
   worst observed, CPU/memory, camera/device, and concurrent load. A sub-three
   second objective is a target to measure, not a guarantee.
7. **Review:** have the owner review the protocol before sample collection and
   results before any operational use. Failed or uncertain results preserve
   manual attendance; do not tune against the held-out test set.

Current policy rejects a whole scan if any frame returns `SPOOF_SUSPECTED`,
then requires two PAD-passed matching frames otherwise. This is a coded policy,
not evaluated PAD performance. Record any future policy change explicitly and
obtain owner review before real processing.

## Remaining blockers

1. Written, exact-checkpoint rights and training-data provenance for all four
   artifacts; all are `PENDING` (see linked clearance matrix and draft
   inquiries). Do not download/run them while pending.
2. Owner-approved recognition/PAD evaluation protocol and acceptance criteria;
   no real-model evaluation has run.
3. Privacy-owner decisions listed above, then publish the exact policy version
   and date; institutional permission is confirmed, individual consent is not
   waived.
4. Only after those gates: separately consenting adult volunteer (not a cadet)
   and isolated disposable local environment.
5. Real-camera integration and failure testing, including withdrawal,
   revocation, PAD failures, duplicate/concurrent scans, and manual fallback.

No automated mock test, static review, or frontend/backend build closes these
gates.

## Task completion checklist

- [x] Preserve the PR #58 and #59 worktrees, branch heads, and existing local changes.
- [x] Implement the authenticated cadet consent interface and existing consent API integration.
- [x] Implement clearance-gated five-frame staff enrollment using the existing endpoint.
- [x] Implement the hands-free automatic scanner against the dedicated 1:N identification endpoint.
- [x] Keep selected-cadet 1:1 verification isolated from the automatic scanner.
- [x] Keep manual attendance independent and retain hosted-runtime/provider denial.
- [x] Bind attendance persistence to the exact enrollment, consent grant, and encrypted-template fingerprint.
- [x] Serialize consent/enrollment lifecycle changes with attendance writes using shared row locks and a final session/lease compare-and-set.
- [x] Reject an active enrollment overwrite and reject any SPOOF_SUSPECTED frame.
- [x] Run mocked frontend, backend, and face-service verification and builds.
- [ ] Obtain checkpoint-specific rights and training-data provenance answers for all four pending artifacts.
- [ ] Approve and publish retention, deletion, controller/contact, withdrawal, policy-version/date, and local-pilot handling details.
- [ ] Approve recognition/PAD sample-size plan, acceptance criteria, threat model, and performance envelope.
- [ ] Install cleared artifacts and complete real-model smoke and recognition/PAD evaluations.
- [ ] Run isolated local camera enrollment/attendance with a separately consenting adult volunteer.

The unchecked items are hard gates. No real biometric processing or local
volunteer test has been performed.
