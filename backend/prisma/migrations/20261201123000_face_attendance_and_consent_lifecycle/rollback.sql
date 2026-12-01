-- Reversible rollback script for 20261201123000_face_attendance_and_consent_lifecycle
-- NOTE: Only run in isolated development/rollback drills after archiving records.

DROP TABLE IF EXISTS "public"."AttendanceCorrectionLog";
DROP TABLE IF EXISTS "public"."BiometricVerificationAttempt";
DROP TABLE IF EXISTS "public"."BiometricEnrollment";
DROP TABLE IF EXISTS "public"."BiometricConsent";

ALTER TABLE "public"."TrainingAttendance"
  DROP COLUMN IF EXISTS "verificationAttemptId",
  DROP COLUMN IF EXISTS "correctionReason";

DROP INDEX IF EXISTS "public"."TrainingSession_activeOperatorId_idx";
ALTER TABLE "public"."TrainingSession"
  DROP COLUMN IF EXISTS "operatorLockExpiresAt",
  DROP COLUMN IF EXISTS "operatorLockedAt",
  DROP COLUMN IF EXISTS "operatorLeaseToken",
  DROP COLUMN IF EXISTS "activeOperatorId",
  DROP COLUMN IF EXISTS "pausedAt",
  DROP COLUMN IF EXISTS "notes";

ALTER TABLE "public"."User"
  DROP COLUMN IF EXISTS "wingCategory";
