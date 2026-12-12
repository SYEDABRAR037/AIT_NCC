import { Prisma } from '@prisma/client';

/**
 * Lock order shared by attendance persistence and every consent/enrollment
 * mutation: User -> BiometricEnrollment -> BiometricConsent (id order).
 *
 * The User row is the stable serialization anchor when an enrollment or grant
 * does not exist yet. PostgreSQL keeps these FOR UPDATE locks until the
 * enclosing transaction commits or rolls back.
 */
export async function lockBiometricSubjectLifecycle(
  tx: Prisma.TransactionClient,
  subjectCadetId: string,
): Promise<boolean> {
  const subject = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM public."User"
    WHERE "id" = ${subjectCadetId}
    FOR UPDATE
  `);
  if (subject.length !== 1) return false;

  await tx.$queryRaw<Array<{ id: string; consentGrantId: string | null }>>(Prisma.sql`
    SELECT "id", "consentGrantId" FROM public."BiometricEnrollment"
    WHERE "cadetId" = ${subjectCadetId}
    FOR UPDATE
  `);

  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM public."BiometricConsent"
    WHERE "subjectCadetId" = ${subjectCadetId}
      AND "purpose" IN ('ATTENDANCE_1_TO_1', 'ATTENDANCE_1_TO_N')
    ORDER BY "id"
    FOR UPDATE
  `);

  return true;
}
