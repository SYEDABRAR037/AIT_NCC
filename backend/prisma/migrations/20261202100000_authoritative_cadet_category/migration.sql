-- Add an explicit NCC division for reporting. Existing records remain NULL;
-- no values are inferred from names, regimental numbers, or wingCategory.
DO $$ BEGIN
  CREATE TYPE "public"."CadetCategory" AS ENUM ('SW', 'SD');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "public"."User"
  ADD COLUMN IF NOT EXISTS "cadetCategory" "public"."CadetCategory";

CREATE INDEX IF NOT EXISTS "User_cadetCategory_idx"
  ON "public"."User"("cadetCategory");
