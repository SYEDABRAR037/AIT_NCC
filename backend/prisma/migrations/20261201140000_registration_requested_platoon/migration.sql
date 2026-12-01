-- Store an applicant's platoon preference separately from the official
-- assignment, which is set by ANO/Admin during final approval.
ALTER TABLE "public"."User"
ADD COLUMN "requestedPlatoonName" TEXT;
