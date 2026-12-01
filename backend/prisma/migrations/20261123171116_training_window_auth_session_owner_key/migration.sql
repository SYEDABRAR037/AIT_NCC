ALTER TABLE "public"."TrainingSession"
    ADD COLUMN "attendance_window_start_at" TIMESTAMPTZ(6),
    ADD COLUMN "attendance_window_end_at" TIMESTAMPTZ(6),
    ADD COLUMN "attendance_window_time_zone_id" VARCHAR(64);

CREATE UNIQUE INDEX "AuthSession_id_userId_key"
    ON "public"."AuthSession"("id", "userId");
