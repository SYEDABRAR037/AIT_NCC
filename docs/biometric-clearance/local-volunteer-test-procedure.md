# AIT NCC — Controlled Adult Volunteer Test Procedure (Not Authorized Yet)

**Status: PREPARATION ONLY — do not execute until every gate is approved.**
No volunteer, cadet, camera image, face descriptor, database record or model inference was used to prepare this procedure.

## Required approvals and setup

1. Complete and publish the owner-approved 1:N policy with a fixed version/hash, retention/deletion/backup terms, contact, minors rule and legal/privacy review.
2. Obtain documented rights clearance for the exact FaceAPI recognition files and both MiniFASNet PAD checkpoints/conversions for local institutional use. Approve the evaluation protocol and numeric thresholds before any inference.
3. Complete security review; verify all provider gates are closed by default and only a separately approved local test configuration could enable the service. Never enable hosted processing.
4. Use one separately consenting adult who is not an NCC cadet. Explain optionality, purpose, retention/deletion, withdrawal and manual alternative. Do not proceed without their own informed consent.
5. Create a unique disposable loopback PostgreSQL database with synthetic app records only. Ensure DATABASE_URL and DIRECT_URL refer to the same loopback host, port and database. Never use NCC/staging/production data.
6. Run frontend, backend and face service locally; restrict face-service host port to 127.0.0.1; use local-only service authentication and encryption keys. Keep secrets and model files outside Git. Confirm there are no hosted-runtime markers and no production endpoints.
7. Record the approved code commit, model checksums, hardware, camera and test protocol. Do not log or retain frames, descriptors, decrypted templates or secrets.

## Test sequence after approval

1. Adult volunteer signs into their own test identity and grants the exact published ATTENDANCE_1_TO_N consent.
2. Confirm server status reports subject-authored current consent and no active enrollment. Staff uses only the already-authorized enrollment path to select that test identity; it must not create consent.
3. Volunteer starts the five-frame enrollment only after the UI confirms consent and approved provider status. Backend performs FaceAPI validation and PAD, stores only the encrypted FaceAPI template/metadata, and does not retain images. Verify model/provider/descriptor metadata and encryption through a synthetic-safe inspection method that never prints plaintext.
4. Authorized staff starts an active local session. The camera station runs automatic roster identification with no per-cadet selection. Backend derives the session roster, loads only eligible consented FaceAPI templates, verifies three fresh frames with server-side PAD, and calls the canonical writer only after the 1:N decision.
5. Confirm the server-returned actual test identity and attendance appear only after the transaction commits. Verify one attendance row and one session counter increment; repeat the scan and confirm duplicate rejection.
6. Test an unknown adult identity, poor/no/multiple face, camera disconnect, provider failure, PAD spoof suspicion, unauthorized operator, out-of-scope identity, closed session, expired lease, concurrent duplicate scan, withdrawal, enrollment revocation and re-enrollment race. Failed cases must not create a record.
7. Subject withdraws through their own account. Verify future matching is blocked and the approved deletion/revocation/backup process completes; record only non-biometric outcome evidence.
8. Confirm independent manual attendance still works. Destroy the disposable database and local test artifacts according to the approved deletion procedure; record cleanup evidence.

Do not collect more samples than the approved evaluation plan permits. Do not run print/replay attack tests without an approved, controlled PAD protocol. If a real checkpoint, policy, consent, PAD or security gate is not cleared, stop before enrollment or inference and use synthetic/mocked tests only.
