-- DESTRUCTIVE teardown for 20261201123000_face_attendance_and_consent_lifecycle.
-- This permanently drops biometric consent, enrollment, verification and correction data,
-- plus lifecycle columns. Do not use for routine application rollback or on shared/hosted data.
-- A database owner must explicitly acknowledge the data loss in this session before execution:
-- SET ncc.biometric_destructive_rollback_approved = 'I_ACKNOWLEDGE_PERMANENT_DATA_LOSS';

DO $$
BEGIN
  IF current_setting('ncc.biometric_destructive_rollback_approved', true)
      IS DISTINCT FROM 'I_ACKNOWLEDGE_PERMANENT_DATA_LOSS' THEN
    RAISE EXCEPTION 'Destructive biometric teardown blocked; database-owner acknowledgement is required.';
  END IF;
END $$;

-- Use only on a disposable database or after a separately approved restore/retention decision.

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
