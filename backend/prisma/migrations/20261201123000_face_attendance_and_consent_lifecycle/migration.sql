-- Additive, zero-data-loss migration for Attendance Session Lifecycle, Operator Lease Tokens,
-- Corrections, Reports & Gated Biometric Consent Lifecycle.
-- Existing User rows keep wingCategory = NULL (never backfilled or guessed from platoonName).

ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "wingCategory" TEXT;

ALTER TABLE "public"."TrainingSession"
  ADD COLUMN IF NOT EXISTS "notes" TEXT,
  ADD COLUMN IF NOT EXISTS "pausedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "activeOperatorId" TEXT,
  ADD COLUMN IF NOT EXISTS "operatorLeaseToken" TEXT,
  ADD COLUMN IF NOT EXISTS "operatorLockedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "operatorLockExpiresAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "TrainingSession_activeOperatorId_idx"
  ON "public"."TrainingSession"("activeOperatorId");

ALTER TABLE "public"."TrainingAttendance"
  ADD COLUMN IF NOT EXISTS "correctionReason" TEXT,
  ADD COLUMN IF NOT EXISTS "verificationAttemptId" TEXT;

CREATE TABLE IF NOT EXISTS "public"."BiometricConsent" (
  "id" TEXT NOT NULL,
  "subjectCadetId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL DEFAULT 'ATTENDANCE_1_TO_1',
  "providerType" TEXT NOT NULL DEFAULT 'SUBJECT',
  "guardianName" TEXT,
  "guardianRelationship" TEXT,
  "guardianEvidenceRef" TEXT,
  "policyVersion" TEXT NOT NULL,
  "policyTextHash" TEXT NOT NULL,
  "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "revokedByUserId" TEXT,
  "revocationReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BiometricConsent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BiometricConsent_subjectCadetId_purpose_revokedAt_idx"
  ON "public"."BiometricConsent"("subjectCadetId", "purpose", "revokedAt");

-- Enforce at most one active (non-revoked) grant per (subjectCadetId, purpose) concurrently.
CREATE UNIQUE INDEX IF NOT EXISTS "BiometricConsent_active_subject_purpose_key"
  ON "public"."BiometricConsent"("subjectCadetId", "purpose")
  WHERE "revokedAt" IS NULL;

CREATE TABLE IF NOT EXISTS "public"."BiometricEnrollment" (
  "id" TEXT NOT NULL,
  "cadetId" TEXT NOT NULL,
  "consentGrantId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'NOT_ENROLLED',
  "encryptedTemplate" TEXT,
  "providerId" TEXT,
  "qualityScore" DOUBLE PRECISION,
  "enrolledByUserId" TEXT,
  "enrolledAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BiometricEnrollment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BiometricEnrollment_cadetId_key"
  ON "public"."BiometricEnrollment"("cadetId");
CREATE INDEX IF NOT EXISTS "BiometricEnrollment_status_idx"
  ON "public"."BiometricEnrollment"("status");
CREATE INDEX IF NOT EXISTS "BiometricEnrollment_consentGrantId_idx"
  ON "public"."BiometricEnrollment"("consentGrantId");

CREATE TABLE IF NOT EXISTS "public"."BiometricVerificationAttempt" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "operatorId" TEXT NOT NULL,
  "matchedCadetId" TEXT,
  "challengeId" TEXT,
  "outcome" TEXT NOT NULL,
  "livenessOutcome" TEXT,
  "confidenceScore" DOUBLE PRECISION,
  "durationMs" INTEGER,
  "providerId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BiometricVerificationAttempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BiometricVerificationAttempt_sessionId_createdAt_idx"
  ON "public"."BiometricVerificationAttempt"("sessionId", "createdAt");
CREATE INDEX IF NOT EXISTS "BiometricVerificationAttempt_matchedCadetId_idx"
  ON "public"."BiometricVerificationAttempt"("matchedCadetId");

CREATE TABLE IF NOT EXISTS "public"."AttendanceCorrectionLog" (
  "id" TEXT NOT NULL,
  "attendanceId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "cadetId" TEXT NOT NULL,
  "previousStatus" TEXT NOT NULL,
  "newStatus" TEXT NOT NULL,
  "previousMethod" TEXT,
  "newMethod" TEXT,
  "reason" TEXT NOT NULL,
  "correctedById" TEXT NOT NULL,
  "correctedByName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AttendanceCorrectionLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AttendanceCorrectionLog_sessionId_createdAt_idx"
  ON "public"."AttendanceCorrectionLog"("sessionId", "createdAt");
CREATE INDEX IF NOT EXISTS "AttendanceCorrectionLog_cadetId_idx"
  ON "public"."AttendanceCorrectionLog"("cadetId");

ALTER TABLE "public"."BiometricConsent"
  ADD CONSTRAINT "BiometricConsent_subjectCadetId_fkey"
    FOREIGN KEY ("subjectCadetId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "BiometricConsent_revokedByUserId_fkey"
    FOREIGN KEY ("revokedByUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."BiometricEnrollment"
  ADD CONSTRAINT "BiometricEnrollment_cadetId_fkey"
    FOREIGN KEY ("cadetId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "BiometricEnrollment_consentGrantId_fkey"
    FOREIGN KEY ("consentGrantId") REFERENCES "public"."BiometricConsent"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "BiometricEnrollment_enrolledByUserId_fkey"
    FOREIGN KEY ("enrolledByUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."BiometricVerificationAttempt"
  ADD CONSTRAINT "BiometricVerificationAttempt_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "public"."TrainingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "BiometricVerificationAttempt_operatorId_fkey"
    FOREIGN KEY ("operatorId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "BiometricVerificationAttempt_matchedCadetId_fkey"
    FOREIGN KEY ("matchedCadetId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."AttendanceCorrectionLog"
  ADD CONSTRAINT "AttendanceCorrectionLog_attendanceId_fkey"
    FOREIGN KEY ("attendanceId") REFERENCES "public"."TrainingAttendance"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "AttendanceCorrectionLog_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "public"."TrainingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "AttendanceCorrectionLog_cadetId_fkey"
    FOREIGN KEY ("cadetId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "AttendanceCorrectionLog_correctedById_fkey"
    FOREIGN KEY ("correctedById") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Least-privilege RLS & role grants for the 4 new public tables (matching staging DB remediation).
ALTER TABLE "public"."BiometricConsent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."BiometricEnrollment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."BiometricVerificationAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."AttendanceCorrectionLog" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
  new_tables TEXT[] := ARRAY[
    'BiometricConsent',
    'BiometricEnrollment',
    'BiometricVerificationAttempt',
    'AttendanceCorrectionLog'
  ];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE "public".%I FROM "anon"', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE "public".%I FROM "authenticated"', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ncc_app_runtime') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public".%I TO "ncc_app_runtime"', tbl);
      EXECUTE format('DROP POLICY IF EXISTS "ncc_app_runtime_all" ON "public".%I', tbl);
      EXECUTE format('CREATE POLICY "ncc_app_runtime_all" ON "public".%I FOR ALL TO "ncc_app_runtime" USING (true) WITH CHECK (true)', tbl);
    END IF;
  END LOOP;
END $$;
