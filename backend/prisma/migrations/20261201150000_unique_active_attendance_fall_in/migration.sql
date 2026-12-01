-- A fall-in is unit-wide; operator assignments limit each operator's roster,
-- not the identity of the shared session. This database constraint also
-- protects against duplicate creates during concurrent requests and rolling
-- backend restarts. Existing duplicate ACTIVE/PAUSED activity/date pairs must
-- be reviewed and resolved before this migration can be applied.
CREATE UNIQUE INDEX "TrainingSession_active_fall_in_scope_key"
ON "public"."TrainingSession" ((("date" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date), lower(btrim("activity")))
WHERE "status" IN ('ACTIVE', 'PAUSED');
