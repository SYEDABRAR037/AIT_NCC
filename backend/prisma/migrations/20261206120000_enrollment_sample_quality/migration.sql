-- Add only per-sample numeric quality metadata. No biometric image or template data changes.
ALTER TABLE "public"."BiometricEnrollment"
  ADD COLUMN "sampleQualityScores" JSONB;
