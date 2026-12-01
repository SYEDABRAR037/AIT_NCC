-- Add durable scheduling and lease metadata for attendance notification jobs.
-- The default makes every pre-existing QUEUED row immediately due. Existing
-- status and delivery history fields are intentionally left unchanged: SENT
-- rows are not replayed, and ambiguous FAILED rows are not reclassified.
ALTER TABLE "public"."AttendanceNotification"
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "leaseToken" UUID,
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3),
  ADD COLUMN "lastAttemptAt" TIMESTAMP(3);

CREATE INDEX "AttendanceNotification_due_jobs_idx"
  ON "public"."AttendanceNotification"("status", "nextAttemptAt", "queuedAt");

CREATE INDEX "AttendanceNotification_expired_leases_idx"
  ON "public"."AttendanceNotification"("status", "leaseExpiresAt");
