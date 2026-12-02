# Attendance and biometric architecture

## Existing attendance authority

The Express/Prisma backend remains the authority for identity, assignment scope,
session state, attendance writes, corrections, audit, and reporting. The existing
models are `User`, `TrainingSession`, `TrainingAttendance`, `AttendanceCorrectionLog`,
`BiometricConsent`, `BiometricEnrollment`, `BiometricTemplate`, and
`BiometricVerificationAttempt`. This feature does not create a parallel attendance
schema.

Manual attendance continues through the existing authenticated attendance routes.
The unique `(sessionId, cadetId)` key remains the duplicate-write boundary.

## SW / SD classification

`User.wingCategory` remains HIS-SWS/HER-SWS. The additive `cadetCategory` field is
the separate authoritative SW/SD classification. It is nullable; existing records
remain unclassified until an administrator assigns a value with an audited NCC
record reference. No value is inferred from name, platoon, gender, or identifier.
Reports show partial totals and the unclassified count rather than claiming the
category breakdown is complete.

## Face-service boundary

The new internal FastAPI package is designed for private backend-to-backend use.
Node remains the only attendance writer. The service secret is required for
processing routes; galleries are memory-only and expire, and health responses do
not reveal configuration values. Current inference endpoints remain disabled:
the service has no cleared model artifacts or operational recognition/PAD engine.
No face image or model weight is checked into this repository.

Do not expose the service publicly or enable biometric requests while the model,
PAD, privacy, and institutional gates in `biometric-provider-research.md` remain
open. A camera preview or synthetic fixture is not identity recognition.
