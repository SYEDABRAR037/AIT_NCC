import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import {
  assertNoEnvironmentProvisioningOverrides,
  assertOfficerStagingTarget,
  assertPhase21MigrationState,
  assertRequiredColumns,
  assertRequiredEnums,
  assertRuntimeDatabaseIdentity,
  assertSchemaSnapshot,
  defaultCredentialFileStore,
  generateTemporaryPassword,
  ProvisioningSafetyError,
  readRuntimeIdentity,
  readSchemaSnapshot,
  resolveExpectedStagingAddresses,
  validateRootCertificate,
  type CredentialFileStore,
  type SchemaSnapshot,
} from './provisionStagingTestAccounts';
import {
  STAGING_OFFICER_TEST_CONSTANTS,
  STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS,
} from '../services/syntheticTestAuthPolicy';
import {
  loadOfficerConfig,
  OFFICER_CONFIG_PATH,
  type OfficerProvisioningConfig,
  OfficerProvisioningError,
  SENIOR_LOGIN_USERNAME,
  SENIOR_TEST_EMAIL,
} from './provisionStagingOfficerTestAccounts';

export const STAFF_CREDENTIALS_PATH = path.resolve(__dirname, '../../.local/staging-staff-login-credentials.txt');

export type StagingStaffSpec = {
  role: 'SENIOR' | 'ADMIN_ANO';
  username: string;
  fullName: string;
  email: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  platoonName: string;
  enrollmentDetails: string;
};

export type StaffPreflightReport = {
  checks: Array<{ name: string; status: 'PASS' | 'FAIL'; detail: string }>;
  ready: boolean;
};

function fail(code: string): never { throw new OfficerProvisioningError(code); }

export function buildStagingStaffSpecs(config: Pick<OfficerProvisioningConfig, 'seniorEmail'>): StagingStaffSpec[] {
  if (config.seniorEmail.trim().toLowerCase() !== SENIOR_TEST_EMAIL) fail('SENIOR_TEST_EMAIL_MUST_USE_RESERVED_SYNTHETIC_IDENTITY');
  return [
    {
      role: 'SENIOR',
      username: SENIOR_LOGIN_USERNAME,
      fullName: STAGING_OFFICER_TEST_CONSTANTS.seniorFullName,
      email: SENIOR_TEST_EMAIL,
      regimentalNumber: SENIOR_LOGIN_USERNAME,
      collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber,
      platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
      enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
    },
    {
      role: 'ADMIN_ANO',
      username: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.username,
      fullName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.fullName,
      email: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email,
      regimentalNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.regimentalNumber,
      collegeRollNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber,
      platoonName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName,
      enrollmentDetails: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.enrollmentDetails,
    },
  ];
}

function safeCode(error: unknown): string {
  if (error instanceof OfficerProvisioningError || error instanceof ProvisioningSafetyError) return error.safeCode;
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  if (code === 'P1000' || code === '28P01') return 'STAGING_DATABASE_AUTHENTICATION_REJECTED';
  if (code === 'P1001' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED') return 'STAGING_DATABASE_UNREACHABLE';
  if (code === 'P1011' || (error instanceof Error && /tls|ssl|certificate/i.test(error.message))) return 'STAGING_DATABASE_TLS_VALIDATION_FAILED';
  return 'STAGING_STAFF_PROVISIONING_FAILED';
}

async function assertCredentialDestination(filePath: string): Promise<void> {
  const parent = await lstat(path.dirname(filePath)).catch(() => fail('PRIVATE_CREDENTIAL_DIRECTORY_REQUIRED'));
  if (!parent.isDirectory() || (parent.mode & 0o077) !== 0) fail('PRIVATE_CREDENTIAL_DIRECTORY_PERMISSIONS_REQUIRED');
  const existing = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    fail('CREDENTIAL_FILE_CHECK_FAILED');
  });
  if (existing) fail('CREDENTIAL_FILE_ALREADY_EXISTS');
}

function assertStaffSchema(snapshot: SchemaSnapshot): void {
  assertSchemaSnapshot(snapshot);
  assertRequiredColumns(snapshot);
  assertRequiredEnums(snapshot);
  assertPhase21MigrationState(snapshot.phase21Migration);
}

function collisionWhere(specs: StagingStaffSpec[]) {
  return { OR: specs.flatMap((spec) => [
    { email: { equals: spec.email, mode: 'insensitive' } },
    { regimentalNumber: { equals: spec.regimentalNumber, mode: 'insensitive' } },
    { collegeRollNumber: { equals: spec.collegeRollNumber, mode: 'insensitive' } },
  ]) };
}

export async function runStagingStaffPreflight(options: {
  config: OfficerProvisioningConfig;
  prisma: any;
  expectedAddresses?: string[];
  validateCa?: (config: Pick<OfficerProvisioningConfig, 'sslRootCertPath'>) => Promise<void>;
  credentialsPath?: string;
}): Promise<StaffPreflightReport> {
  const checks: StaffPreflightReport['checks'] = [];
  const add = (name: string, passed: boolean, message: string) => checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail: message });
  try {
    assertOfficerStagingTarget(options.config);
    buildStagingStaffSpecs(options.config);
    await (options.validateCa || validateRootCertificate)(options.config);
    await assertCredentialDestination(options.credentialsPath || STAFF_CREDENTIALS_PATH);
    add('Pinned staging target, synthetic identities and private credential destination', true, 'Exact staging target and reserved test identities validated.');
  } catch (error) {
    add('Pinned staging target, synthetic identities and private credential destination', false, safeCode(error));
    return { checks, ready: false };
  }

  let addresses: string[];
  try {
    addresses = options.expectedAddresses || await resolveExpectedStagingAddresses();
    if (!addresses.length) fail('STAGING_DATABASE_DNS_IDENTITY_UNAVAILABLE');
    add('Pinned database host DNS', true, 'Pinned database hostname resolves.');
  } catch (error) {
    add('Pinned database host DNS', false, safeCode(error));
    return { checks, ready: false };
  }

  try {
    await options.prisma.$transaction(async (tx: any) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const identity = await readRuntimeIdentity(tx);
      assertRuntimeDatabaseIdentity(identity, addresses);
      const snapshot = await readSchemaSnapshot(tx);
      assertStaffSchema(snapshot);
      const collisions = await tx.user.findMany({ where: collisionWhere(buildStagingStaffSpecs(options.config)), select: { id: true } });
      if (collisions.length) fail('SYNTHETIC_STAFF_IDENTIFIER_COLLISION');
    }, { isolationLevel: 'Serializable' });
    add('Read-only database identity, TLS, schema, migration and identifier checks', true, 'Pinned staging identity and schema passed; no Senior/Admin identifier collisions found.');
  } catch (error) {
    add('Read-only database identity, TLS, schema, migration and identifier checks', false, safeCode(error));
  }
  return { checks, ready: checks.every((check) => check.status === 'PASS') };
}

function accountData(spec: StagingStaffSpec, passwordHash: string, now: Date) {
  return {
    fullName: spec.fullName,
    regimentalNumber: spec.regimentalNumber,
    collegeRollNumber: spec.collegeRollNumber,
    email: spec.email,
    phone: null,
    year: spec.role === 'SENIOR' ? 'First Year' : 'Staff',
    branch: 'Synthetic Test Branch',
    platoonName: spec.platoonName,
    battalion: 'Synthetic Test Battalion',
    company: 'Synthetic Test Company',
    group: 'Synthetic Test Group',
    team: null,
    enrollmentDetails: spec.enrollmentDetails,
    dateOfJoining: now,
    profilePhotoUrl: null,
    passwordHash,
    role: spec.role,
    status: 'ACTIVE' as const,
    emailVerified: false,
    mobileVerified: false,
    rank: 'TEST',
  };
}

function credentialsText(specs: StagingStaffSpec[], passwords: Map<string, string>): string {
  const rows = [
    'AIT NCC staging synthetic staff credentials — private local file only.',
    'These are test-only accounts. Password-only login is restricted to the exact staging identities.',
    '',
  ];
  for (const spec of specs) {
    const password = passwords.get(spec.username);
    if (!password) fail('STAFF_CREDENTIAL_SET_INCOMPLETE');
    rows.push(`Role: ${spec.role}`, `Login username: ${spec.username}`, `Email: ${spec.email}`, `Temporary password: ${password}`, '');
  }
  return `${rows.join('\n')}\n`;
}

/** Create only the two exact test staff identities. Existing Cadet and Platoon Senior rows are never selected or written. */
export async function provisionStagingSyntheticStaff(options: {
  config: OfficerProvisioningConfig;
  prisma: any;
  schemaSnapshot: SchemaSnapshot;
  credentialsPath?: string;
  passwordFactory?: () => string;
  hashPassword?: (value: string) => Promise<string>;
  credentialStore?: CredentialFileStore;
  now?: () => Date;
}): Promise<'created:SENIOR,ADMIN_ANO'> {
  assertOfficerStagingTarget(options.config);
  assertStaffSchema(options.schemaSnapshot);
  const specs = buildStagingStaffSpecs(options.config);
  const filePath = options.credentialsPath || STAFF_CREDENTIALS_PATH;
  const fileStore = options.credentialStore || defaultCredentialFileStore;
  const passwordFactory = options.passwordFactory || generateTemporaryPassword;
  const hashPassword = options.hashPassword || ((value: string) => bcrypt.hash(value, 12));
  let credentialOwner: { path: string; device: number; inode: number } | undefined;
  try {
    await options.prisma.$transaction(async (tx: any) => {
      await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`;
      const addresses = await resolveExpectedStagingAddresses();
      assertRuntimeDatabaseIdentity(await readRuntimeIdentity(tx), addresses);
      const liveSnapshot = await readSchemaSnapshot(tx);
      assertStaffSchema(liveSnapshot);
      const collisions = await tx.user.findMany({ where: collisionWhere(specs), select: { id: true } });
      if (collisions.length) fail('SYNTHETIC_STAFF_IDENTIFIER_COLLISION');

      const passwords = new Map<string, string>();
      const hashes = new Map<string, string>();
      for (const spec of specs) {
        const password = passwordFactory();
        if (typeof password !== 'string' || password.length < 32 || Buffer.byteLength(password, 'utf8') > 72) fail('STAFF_TEMPORARY_PASSWORD_INVALID');
        passwords.set(spec.username, password);
        hashes.set(spec.username, await hashPassword(password));
      }
      credentialOwner = await fileStore.createAtomic(filePath, credentialsText(specs, passwords));
      const now = (options.now || (() => new Date()))();
      for (const spec of specs) {
        await tx.user.create({ data: accountData(spec, hashes.get(spec.username)!, now), select: { id: true } });
      }
    }, { isolationLevel: 'Serializable' });
    return 'created:SENIOR,ADMIN_ANO';
  } catch (error) {
    if (credentialOwner) {
      try { await fileStore.removeOwned(credentialOwner); }
      catch { fail('STAFF_CREDENTIAL_CLEANUP_FAILED'); }
    }
    if (error instanceof OfficerProvisioningError || error instanceof ProvisioningSafetyError) throw error;
    fail('STAGING_STAFF_PROVISIONING_TRANSACTION_FAILED');
  }
}

async function cli(args = process.argv.slice(2)): Promise<void> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--preflight-only')) fail('CLI_ARGUMENTS_INVALID');
  const config = await loadOfficerConfig(OFFICER_CONFIG_PATH);
  assertNoEnvironmentProvisioningOverrides(process.env);
  assertOfficerStagingTarget(config);
  await validateRootCertificate(config);
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    const preflight = await runStagingStaffPreflight({ config, prisma, credentialsPath: STAFF_CREDENTIALS_PATH });
    for (const check of preflight.checks) console.log(`[${check.status}] ${check.name}: ${check.detail}`);
    console.log(`[VERDICT] ${preflight.ready ? 'READY FOR TWO SYNTHETIC STAFF ACCOUNTS' : 'NOT READY'}`);
    if (!preflight.ready || args[0] === '--preflight-only') {
      if (!preflight.ready) process.exitCode = 1;
      return;
    }
    const schemaSnapshot = await readSchemaSnapshot(prisma);
    const result = await provisionStagingSyntheticStaff({ config, prisma, schemaSnapshot });
    console.log(`[CREATED] ${result.slice('created:'.length)}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  cli().catch((error: unknown) => {
    console.error(`[BLOCKED] ${safeCode(error)}`);
    process.exitCode = 1;
  });
}
