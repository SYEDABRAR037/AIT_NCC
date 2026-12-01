-- Private schema for fail-closed biometric challenge quota, policy, and integrity gate tables.
-- Matches schema.prisma models in @@schema("app_private").
-- Operational policy rows are intentionally not seeded until separate provider clearance.

CREATE SCHEMA IF NOT EXISTS "app_private";

CREATE TYPE "app_private"."biometric_challenge_purpose" AS ENUM ('ATTENDANCE_1_TO_1');
CREATE TYPE "app_private"."biometric_challenge_integrity_state" AS ENUM ('BLOCKED', 'READY');
CREATE TYPE "app_private"."biometric_challenge_integrity_actor_kind" AS ENUM ('SYSTEM', 'SERVICE', 'DATABASE_OPERATOR');

CREATE TABLE "app_private"."biometric_challenge_policy" (
    "policy_version" TEXT NOT NULL,
    "policy_hash" CHAR(64) NOT NULL,
    "max_challenge_ttl_ms" BIGINT NOT NULL,
    "global_outstanding_limit" INTEGER NOT NULL,
    "subject_outstanding_limit" INTEGER NOT NULL,
    "retained_limit" INTEGER NOT NULL,
    "global_token_capacity" DECIMAL(18,6) NOT NULL,
    "global_refill_per_second" DECIMAL(18,6) NOT NULL,
    "subject_token_capacity" DECIMAL(18,6) NOT NULL,
    "subject_refill_per_second" DECIMAL(18,6) NOT NULL,
    "consumed_retention_ms" BIGINT NOT NULL,
    "expired_retention_ms" BIGINT NOT NULL,
    "cleanup_batch_limit" INTEGER NOT NULL,
    "cleanup_subject_limit" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "biometric_challenge_policy_pkey" PRIMARY KEY ("policy_version")
);

CREATE TABLE "app_private"."biometric_challenge_global_quota" (
    "singleton_key" TEXT NOT NULL,
    "active_policy_version" TEXT NOT NULL,
    "global_outstanding" INTEGER NOT NULL DEFAULT 0,
    "retained_count" INTEGER NOT NULL DEFAULT 0,
    "global_token_balance" DECIMAL(18,6) NOT NULL,
    "global_refilled_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "biometric_challenge_global_quota_pkey" PRIMARY KEY ("singleton_key")
);

CREATE TABLE "app_private"."biometric_challenge_subject_quota" (
    "subject_user_id" TEXT NOT NULL,
    "outstanding" INTEGER NOT NULL DEFAULT 0,
    "token_balance" DECIMAL(18,6) NOT NULL,
    "refilled_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "biometric_challenge_subject_quota_pkey" PRIMARY KEY ("subject_user_id")
);

CREATE TABLE "app_private"."biometric_verification_challenge" (
    "id" TEXT NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "subject_user_id" TEXT NOT NULL,
    "training_session_id" TEXT NOT NULL,
    "auth_session_id" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "purpose" "app_private"."biometric_challenge_purpose" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),

    CONSTRAINT "biometric_verification_challenge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app_private"."biometric_challenge_integrity_gate" (
    "singleton_key" TEXT NOT NULL,
    "state" "app_private"."biometric_challenge_integrity_state" NOT NULL,
    "reason_code" TEXT NOT NULL,
    "policy_version" TEXT,
    "state_revision" BIGINT NOT NULL DEFAULT 1,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "actor_kind" "app_private"."biometric_challenge_integrity_actor_kind" NOT NULL,
    "actor_principal" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "audit_reference" TEXT,

    CONSTRAINT "biometric_challenge_integrity_gate_pkey" PRIMARY KEY ("singleton_key")
);

CREATE TABLE "app_private"."biometric_challenge_integrity_event" (
    "id" BIGSERIAL NOT NULL,
    "singleton_key" TEXT NOT NULL,
    "state_revision" BIGINT NOT NULL,
    "previous_state" "app_private"."biometric_challenge_integrity_state",
    "new_state" "app_private"."biometric_challenge_integrity_state" NOT NULL,
    "reason_code" TEXT NOT NULL,
    "policy_version" TEXT,
    "actor_kind" "app_private"."biometric_challenge_integrity_actor_kind" NOT NULL,
    "actor_principal" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "audit_reference" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "biometric_challenge_integrity_event_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "biometric_challenge_policy_policy_hash_key"
    ON "app_private"."biometric_challenge_policy"("policy_hash");

CREATE UNIQUE INDEX "biometric_challenge_token_hash_key"
    ON "app_private"."biometric_verification_challenge"("token_hash");

CREATE INDEX "biometric_challenge_cleanup_expiry_idx"
    ON "app_private"."biometric_verification_challenge"("expires_at", "id");

CREATE INDEX "biometric_challenge_auth_session_idx"
    ON "app_private"."biometric_verification_challenge"("auth_session_id", "id");

CREATE INDEX "biometric_challenge_training_session_idx"
    ON "app_private"."biometric_verification_challenge"("training_session_id", "id");

CREATE UNIQUE INDEX "biometric_challenge_integrity_event_revision_key"
    ON "app_private"."biometric_challenge_integrity_event"("singleton_key", "state_revision");

CREATE INDEX "biometric_challenge_integrity_event_time_idx"
    ON "app_private"."biometric_challenge_integrity_event"("occurred_at", "id");

ALTER TABLE "app_private"."biometric_challenge_global_quota"
    ADD CONSTRAINT "biometric_challenge_global_quota_active_policy_version_fkey"
    FOREIGN KEY ("active_policy_version") REFERENCES "app_private"."biometric_challenge_policy"("policy_version")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_challenge_subject_quota"
    ADD CONSTRAINT "biometric_challenge_subject_quota_subject_user_id_fkey"
    FOREIGN KEY ("subject_user_id") REFERENCES "public"."User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_verification_challenge"
    ADD CONSTRAINT "biometric_verification_challenge_subject_user_id_fkey"
    FOREIGN KEY ("subject_user_id") REFERENCES "public"."User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_verification_challenge"
    ADD CONSTRAINT "biometric_verification_challenge_training_session_id_fkey"
    FOREIGN KEY ("training_session_id") REFERENCES "public"."TrainingSession"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_verification_challenge"
    ADD CONSTRAINT "biometric_challenge_auth_owner_fk"
    FOREIGN KEY ("auth_session_id", "subject_user_id") REFERENCES "public"."AuthSession"("id", "userId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_verification_challenge"
    ADD CONSTRAINT "biometric_verification_challenge_policy_version_fkey"
    FOREIGN KEY ("policy_version") REFERENCES "app_private"."biometric_challenge_policy"("policy_version")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_challenge_integrity_gate"
    ADD CONSTRAINT "biometric_challenge_integrity_gate_policy_version_fkey"
    FOREIGN KEY ("policy_version") REFERENCES "app_private"."biometric_challenge_policy"("policy_version")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_challenge_integrity_event"
    ADD CONSTRAINT "biometric_challenge_integrity_event_singleton_key_fkey"
    FOREIGN KEY ("singleton_key") REFERENCES "app_private"."biometric_challenge_integrity_gate"("singleton_key")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "app_private"."biometric_challenge_integrity_event"
    ADD CONSTRAINT "biometric_challenge_integrity_event_policy_version_fkey"
    FOREIGN KEY ("policy_version") REFERENCES "app_private"."biometric_challenge_policy"("policy_version")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Fail-closed initial integrity gate row (BLOCKED / NOT_CONFIGURED)
INSERT INTO "app_private"."biometric_challenge_integrity_gate" (
    "singleton_key",
    "state",
    "reason_code",
    "policy_version",
    "state_revision",
    "actor_kind",
    "actor_principal",
    "audit_reference"
) VALUES (
    'default',
    'BLOCKED',
    'NOT_CONFIGURED',
    NULL,
    1,
    'SYSTEM',
    'prisma_migration',
    '20261129000000_app_private_biometric_challenge_tables'
) ON CONFLICT ("singleton_key") DO NOTHING;

-- Defense-in-depth: enable RLS and deny unprivileged roles on app_private
ALTER TABLE "app_private"."biometric_challenge_policy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_private"."biometric_challenge_global_quota" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_private"."biometric_challenge_subject_quota" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_private"."biometric_verification_challenge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_private"."biometric_challenge_integrity_gate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_private"."biometric_challenge_integrity_event" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA "app_private" FROM "anon"';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA "app_private" FROM "anon"';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA "app_private" FROM "authenticated"';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA "app_private" FROM "authenticated"';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ncc_app_runtime') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA "app_private" FROM "ncc_app_runtime"';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA "app_private" FROM "ncc_app_runtime"';
  END IF;
END $$;
