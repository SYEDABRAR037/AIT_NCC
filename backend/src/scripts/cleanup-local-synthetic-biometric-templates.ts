import { createDisposableTestPrismaClient } from '../scriptPrisma';

const TARGET_EMAIL_SUFFIX = '@ncc.local.test';
const CONFIRMATION = 'I_CONFIRMED_THIS_IS_AN_EMPTY_DISPOSABLE_TEST_DATABASE';

type CleanupCandidate = {
  id: string;
  role: string;
  email: string;
  biometricTemplate?: { id: string } | null;
  biometricEnrollment?: { status: string; encryptedTemplate: string | null } | null;
};

export function selectLocalSyntheticCadetCleanupTargets<T extends CleanupCandidate>(rows: T[]): T[] {
  return rows.filter((row) => row.role === 'CADET' && row.email.toLowerCase().endsWith(TARGET_EMAIL_SUFFIX));
}

function requireDisposableRun(): { databaseName: string; roleName: string } {
  if (process.env.ALLOW_DISPOSABLE_TEST_DB !== 'true') throw new Error('Set ALLOW_DISPOSABLE_TEST_DB=true.');
  if (process.env.NCC_DISPOSABLE_DB_CONFIRMATION !== CONFIRMATION) throw new Error('Disposable database confirmation is missing.');
  const runId = process.env.NCC_ATTENDANCE_IT_RUN_ID || '';
  if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(runId)) {
    throw new Error('NCC_ATTENDANCE_IT_RUN_ID must be a UUID.');
  }
  const compact = runId.replace(/-/g, '').toLowerCase();
  const databaseName = `ncc_attendance_test_${compact}`;
  const roleName = `ncc_it_${compact}`;
  const rawUrl = process.env.DISPOSABLE_TEST_DATABASE_URL || '';
  if (!rawUrl || rawUrl !== process.env.DATABASE_URL || rawUrl !== process.env.DIRECT_URL) {
    throw new Error('DISPOSABLE_TEST_DATABASE_URL, DATABASE_URL and DIRECT_URL must be the same dedicated URL.');
  }
  if (process.env.NCC_ATTENDANCE_IT_DATABASE_NAME !== databaseName || process.env.NCC_ATTENDANCE_IT_DATABASE_ROLE !== roleName) {
    throw new Error('Database name and role must match the run UUID.');
  }
  let target: URL;
  try { target = new URL(rawUrl); } catch { throw new Error('Disposable PostgreSQL URL is invalid.'); }
  if (!['127.0.0.1', 'localhost', '::1'].includes(target.hostname.toLowerCase())
      || Number(target.port || '5432') !== 55432
      || target.pathname.slice(1) !== databaseName
      || decodeURIComponent(target.username) !== roleName) {
    throw new Error('Refusing cleanup: target is not the exact run-bound loopback PostgreSQL 17 database.');
  }
  return { databaseName, roleName };
}

async function main(): Promise<void> {
  const expected = requireDisposableRun();
  const prisma = createDisposableTestPrismaClient();
  try {
    const identities = await prisma.$queryRawUnsafe(`
      SELECT current_database() AS database_name,
             current_user AS role_name,
             version() AS server_version,
             r.rolsuper AS is_superuser,
             pg_get_userbyid(d.datdba) AS owner_name
      FROM pg_roles r
      CROSS JOIN pg_database d
      WHERE r.rolname = current_user AND d.datname = current_database()
    `) as Array<{ database_name: string; role_name: string; server_version: string; is_superuser: boolean; owner_name: string }>;
    const identity = identities[0];
    if (!identity
        || identity.database_name !== expected.databaseName
        || identity.role_name !== expected.roleName
        || identity.owner_name !== expected.roleName
        || identity.is_superuser
        || !/^PostgreSQL 17\./.test(identity.server_version)) {
      throw new Error('Live database identity did not match the run-bound non-superuser PostgreSQL 17 target; no cleanup was performed.');
    }

    const allLocalDomainCadets = await prisma.user.findMany({
      where: { role: 'CADET', email: { endsWith: TARGET_EMAIL_SUFFIX, mode: 'insensitive' } },
      select: {
        id: true,
        role: true,
        email: true,
        biometricTemplate: { select: { id: true } },
        biometricEnrollment: { select: { status: true, encryptedTemplate: true } },
      },
    }) as CleanupCandidate[];
    const targets = selectLocalSyntheticCadetCleanupTargets(allLocalDomainCadets);
    let resetCount = 0;
    let deletedTemplateCount = 0;
    for (const cadet of targets) {
      const enrollment = cadet.biometricEnrollment;
      const needsReset = Boolean(cadet.biometricTemplate)
        || Boolean(enrollment && (enrollment.status !== 'NOT_ENROLLED' || enrollment.encryptedTemplate));
      if (!needsReset) continue;
      await prisma.$transaction(async (tx: any) => {
        const deleted = await tx.biometricTemplate.deleteMany({ where: { cadetId: cadet.id } });
        const enrollmentUpdate = await tx.biometricEnrollment.updateMany({
          where: { cadetId: cadet.id },
          data: {
            status: 'NOT_ENROLLED', encryptedTemplate: null, providerId: null, qualityScore: null,
            enrolledByUserId: null, enrolledAt: null, revokedAt: null, failureReason: null,
          },
        });
        await tx.auditLog.create({ data: {
          actorId: 'LOCAL_DISPOSABLE_TEMPLATE_CLEANUP',
          actorName: 'Local synthetic biometric cleanup script',
          action: 'LOCAL_SYNTHETIC_BIOMETRIC_TEMPLATE_RESET',
          targetType: 'BiometricTemplate',
          targetId: cadet.id,
          details: JSON.stringify({ emailDomain: 'ncc.local.test', deletedTemplateCount: deleted.count, enrollmentRowsReset: enrollmentUpdate.count, resultingStatus: 'NOT_ENROLLED', consentPreserved: true }),
        } });
        deletedTemplateCount += deleted.count;
        resetCount += 1;
      });
    }
    console.log(`Verified disposable database ${expected.databaseName} (PostgreSQL 17, loopback, non-superuser owner).`);
    console.log(`Synthetic @ncc.local.test cadets checked: ${targets.length}; enrollment rows reset: ${resetCount}; template rows deleted: ${deletedTemplateCount}; audit rows written: ${resetCount}.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(`[LOCAL TEMPLATE CLEANUP REFUSED/FAILED] ${error instanceof Error ? error.message : 'Unknown error.'}`);
    process.exitCode = 1;
  });
}
