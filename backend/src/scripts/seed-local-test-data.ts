import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createExplicitUtilityPrismaClient } from '../scriptPrisma';

const CONFIRMATION = 'I_CONFIRMED_THIS_IS_A_LOCAL_DISPOSABLE_TEST_DATABASE';
const ACCOUNT_FILE = path.resolve(__dirname, '../../.local-test-accounts.json');

function fail(message: string): never {
  throw new Error(`[LOCAL SEED FAIL-CLOSED] ${message}`);
}

function validateTarget(): { runId: string; databaseName: string; roleName: string } {
  if (process.env.NODE_ENV !== 'development') fail('NODE_ENV must be development.');
  if (process.env.NCC_LOCAL_SEED_CONFIRMATION !== CONFIRMATION) fail('Explicit disposable database confirmation is required.');
  if (process.env.NCC_ALLOW_UTILITY_DATABASE !== 'true') fail('NCC_ALLOW_UTILITY_DATABASE=true is required.');

  const runId = process.env.NCC_ATTENDANCE_IT_RUN_ID || '';
  if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(runId)) {
    fail('NCC_ATTENDANCE_IT_RUN_ID must be a UUID.');
  }
  const compact = runId.replace(/-/g, '').toLowerCase();
  const databaseName = `ncc_attendance_test_${compact}`;
  const roleName = `ncc_it_${compact}`;
  if (process.env.NCC_ATTENDANCE_IT_DATABASE_NAME !== databaseName
      || process.env.NCC_ATTENDANCE_IT_DATABASE_ROLE !== roleName) {
    fail('Database and role must exactly match the supplied disposable run ID.');
  }

  const rawUrl = process.env.NCC_UTILITY_DATABASE_URL || '';
  const runtimeUrl = process.env.DATABASE_URL || '';
  if (!rawUrl || rawUrl !== runtimeUrl) fail('DATABASE_URL must exactly match NCC_UTILITY_DATABASE_URL.');
  let url: URL;
  try { url = new URL(rawUrl); } catch { fail('The configured database URL is invalid.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname.toLowerCase())
      || Number(url.port || '5432') !== 55432
      || url.pathname.slice(1) !== databaseName
      || decodeURIComponent(url.username) !== roleName) {
    fail('Target must be the exact run-specific PostgreSQL database through loopback port 55432.');
  }
  if (fs.existsSync(ACCOUNT_FILE)) fail('Local credentials file already exists; refusing to reseed or overwrite it.');
  return { runId: compact, databaseName, roleName };
}

async function main(): Promise<void> {
  const target = validateTarget();
  const prisma = createExplicitUtilityPrismaClient('seed');
  const tempFile = `${ACCOUNT_FILE}.${process.pid}.tmp`;
  let transactionCommitted = false;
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
    `) as Array<{
      database_name: string; role_name: string; server_version: string; is_superuser: boolean; owner_name: string;
    }>;
    const [identity] = identities;
    if (!identity
        || identity.database_name !== target.databaseName
        || identity.role_name !== target.roleName
        || identity.owner_name !== target.roleName
        || identity.is_superuser
        || !/^PostgreSQL 17\./.test(identity.server_version)) {
      fail('Live database identity did not match the exact non-superuser PostgreSQL 17 disposable target. No seed data was written.');
    }

    const reservedEmails = [
      'ano@ncc.local.test', 'platoon.senior@ncc.local.test', 'senior@ncc.local.test',
      'cadet1@ncc.local.test', 'cadet2@ncc.local.test', 'cadet3@ncc.local.test',
    ];
    const existing = await prisma.user.findMany({ where: { email: { in: reservedEmails } }, select: { email: true } });
    if (existing.length) fail('Reserved synthetic account emails already exist. Refusing to alter or replace existing records.');

    const definitions = [
      { key: 'admin', fullName: 'Synthetic NCC Administrator', email: reservedEmails[0], role: 'ADMIN_ANO', status: 'ACTIVE', reg: 'LOCAL-ANO-0001', roll: 'LOCAL-ROLL-ANO-0001' },
      { key: 'platoonSenior', fullName: 'Synthetic Platoon Senior', email: reservedEmails[1], role: 'PLATOON_SENIOR', status: 'ACTIVE', reg: 'LOCAL-PS-0001', roll: 'LOCAL-ROLL-PS-0001' },
      { key: 'senior', fullName: 'Synthetic Senior Cadet', email: reservedEmails[2], role: 'SENIOR', status: 'ACTIVE', reg: 'LOCAL-SEN-0001', roll: 'LOCAL-ROLL-SEN-0001' },
      { key: 'cadet1', fullName: 'Synthetic Cadet One', email: reservedEmails[3], role: 'CADET', status: 'ACTIVE', reg: 'LOCAL-CDT-0001', roll: 'LOCAL-ROLL-CDT-0001', category: 'SW' },
      { key: 'cadet2', fullName: 'Synthetic Cadet Two', email: reservedEmails[4], role: 'CADET', status: 'ACTIVE', reg: 'LOCAL-CDT-0002', roll: 'LOCAL-ROLL-CDT-0002', category: 'SD' },
      { key: 'cadet3', fullName: 'Synthetic Cadet Three', email: reservedEmails[5], role: 'CADET', status: 'ACTIVE', reg: 'LOCAL-CDT-0003', roll: 'LOCAL-ROLL-CDT-0003', category: 'SW' },
    ] as const;
    const credentials = definitions.map((account) => ({
      email: account.email,
      role: account.role,
      password: randomBytes(24).toString('base64url'),
    }));
    fs.writeFileSync(tempFile, `${JSON.stringify({ generatedAt: new Date().toISOString(), runId: target.runId, accounts: credentials }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });

    await prisma.$transaction(async (tx: any) => {
      const platoon = await tx.platoon.create({ data: { name: 'Local Test Platoon', description: 'Synthetic local-only test data' } });
      const users: Record<string, string> = {};
      for (const definition of definitions) {
        const credential = credentials.find((item) => item.email === definition.email)!;
        const user = await tx.user.create({ data: {
          fullName: definition.fullName,
          regimentalNumber: definition.reg,
          collegeRollNumber: definition.roll,
          email: definition.email,
          phone: null,
          year: 'First Year',
          branch: 'LOCAL-TEST',
          platoonName: platoon.name,
          passwordHash: await bcrypt.hash(credential.password, 12),
          role: definition.role,
          status: definition.status,
          emailVerified: true,
          mobileVerified: false,
          cadetCategory: 'category' in definition ? definition.category : undefined,
        } });
        users[definition.key] = user.id;
      }

      await tx.platoonSeniorAssignment.create({ data: { platoonSeniorId: users.platoonSenior, platoonId: platoon.id } });
      for (const key of ['cadet1', 'cadet2', 'cadet3']) {
        await tx.seniorAssignment.create({ data: { seniorId: users.senior, cadetId: users[key] } });
        await tx.reviewRecord.create({ data: {
          cadetId: users[key],
          reviewerId: users.admin,
          stage: 'ANO_FINAL_APPROVAL',
          action: 'APPROVE',
          remarks: 'Synthetic local fixture approved for disposable attendance testing.',
        } });
      }
    });
    transactionCommitted = true;

    fs.renameSync(tempFile, ACCOUNT_FILE);
    fs.chmodSync(ACCOUNT_FILE, 0o600);
    console.log('Created six synthetic local accounts, final-approval history, and assignment links in the verified disposable PostgreSQL 17 database.');
    console.log(`Local-only generated passwords are in ${path.relative(process.cwd(), ACCOUNT_FILE)} (ignored, mode 0600).`);
    console.log('No passwords or database credentials were printed.');
  } catch (error) {
    // If the DB transaction committed but an OS-level rename failed, preserve
    // the only local password copy so the operator can recover the seed safely.
    if (!transactionCommitted && fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Local seed failed.');
  process.exitCode = 1;
});
