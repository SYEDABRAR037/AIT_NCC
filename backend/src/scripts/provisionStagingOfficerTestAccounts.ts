import { randomBytes } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import {
  assertAssignmentSchema,
  assertNoEnvironmentProvisioningOverrides,
  assertOfficerStagingTarget,
  assertPhase21MigrationState,
  assertRequiredEnums,
  assertRequiredColumns,
  assertRuntimeDatabaseIdentity,
  assertSchemaSnapshot,
  type CredentialFileStore,
  defaultCredentialFileStore,
  EXPECTED_DATABASE_HOST,
  EXPECTED_PROJECT_REF,
  generateTemporaryPassword,
  ProvisioningSafetyError,
  readRuntimeIdentity,
  readSchemaSnapshot,
  resolveExpectedStagingAddresses,
  validateRootCertificate,
} from './provisionStagingTestAccounts';

export const OFFICER_CONFIG_PATH = path.resolve(__dirname, '../../.local/staging-officers-provisioning.env');
export const OFFICER_CREDENTIALS_PATH = path.resolve(__dirname, '../../.local/staging-officer-test-credentials.txt');
export const OFFICER_TEST_PLATOON_NAME = 'TEST-PHASE44-OFFICERS';
export const OFFICER_TEST_ROLES = ['SENIOR', 'PLATOON_SENIOR'] as const;
export const OFFICER_SCOPE_CADET_EMAIL = 'phase44-officer-scope-cadet@ncc.local.test';

const REQUIRED_KEYS = [
  'NCC_STAGING_OFFICERS_PROVISIONING_ENABLED',
  'NCC_STAGING_OFFICERS_EXPECTED_PROJECT_REF',
  'NCC_STAGING_OFFICERS_DATABASE_URL',
  'NCC_STAGING_OFFICERS_SSL_ROOT_CERT',
  'NCC_STAGING_OFFICERS_TEST_ROLES',
  'NCC_STAGING_OFFICERS_TEST_EMAIL_SENIOR',
  'NCC_STAGING_OFFICERS_TEST_EMAIL_PLATOON_SENIOR',
] as const;

export type OfficerProvisioningConfig = {
  enabled: string;
  expectedProjectRef: string;
  databaseUrl: string;
  sslRootCertPath: string;
  roles: string;
  seniorEmail: string;
  platoonSeniorEmail: string;
};

export type OfficerSpec = {
  role: 'SENIOR' | 'PLATOON_SENIOR';
  fullName: string;
  email: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  emailVerified: false;
};

export type OfficerPreflightReport = {
  target: string;
  checks: Array<{ name: string; status: 'PASS' | 'FAIL'; detail: string }>;
  ready: boolean;
};

export class OfficerProvisioningError extends Error {
  constructor(public readonly safeCode: string) {
    super(safeCode);
    this.name = 'OfficerProvisioningError';
  }
}

function fail(code: string): never { throw new OfficerProvisioningError(code); }

function rejectDuplicateKeys(contents: string): void {
  const seen = new Set<string>();
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) continue;
    if (seen.has(match[1])) fail('LOCAL_CONFIG_DUPLICATE_KEY');
    seen.add(match[1]);
  }
}

export function parseOfficerConfig(contents: string): OfficerProvisioningConfig {
  rejectDuplicateKeys(contents);
  const parsed = dotenv.parse(contents);
  const allowed = new Set<string>(REQUIRED_KEYS);
  if (Object.keys(parsed).some((key) => !allowed.has(key))) fail('LOCAL_CONFIG_CONTAINS_UNEXPECTED_KEY');
  if (REQUIRED_KEYS.some((key) => !parsed[key]?.trim())) fail('LOCAL_CONFIG_VALUE_REQUIRED');
  if (parsed.NCC_STAGING_OFFICERS_EXPECTED_PROJECT_REF !== EXPECTED_PROJECT_REF) fail('EXPECTED_STAGING_PROJECT_MISMATCH');
  const config: OfficerProvisioningConfig = {
    enabled: parsed.NCC_STAGING_OFFICERS_PROVISIONING_ENABLED,
    expectedProjectRef: parsed.NCC_STAGING_OFFICERS_EXPECTED_PROJECT_REF,
    databaseUrl: parsed.NCC_STAGING_OFFICERS_DATABASE_URL,
    sslRootCertPath: parsed.NCC_STAGING_OFFICERS_SSL_ROOT_CERT,
    roles: parsed.NCC_STAGING_OFFICERS_TEST_ROLES,
    seniorEmail: parsed.NCC_STAGING_OFFICERS_TEST_EMAIL_SENIOR.trim().toLowerCase(),
    platoonSeniorEmail: parsed.NCC_STAGING_OFFICERS_TEST_EMAIL_PLATOON_SENIOR.trim().toLowerCase(),
  };
  buildOfficerSpecs(config);
  return config;
}

export async function loadOfficerConfig(filePath = OFFICER_CONFIG_PATH): Promise<OfficerProvisioningConfig> {
  const dirStat = await lstat(path.dirname(filePath)).catch(() => fail('PRIVATE_CONFIG_DIRECTORY_REQUIRED'));
  const fileStat = await lstat(filePath).catch(() => fail('PRIVATE_CONFIG_FILE_REQUIRED'));
  if (!dirStat.isDirectory() || (dirStat.mode & 0o077) !== 0) fail('PRIVATE_CONFIG_DIRECTORY_PERMISSIONS_REQUIRED');
  if (!fileStat.isFile() || (fileStat.mode & 0o077) !== 0) fail('PRIVATE_CONFIG_FILE_PERMISSIONS_REQUIRED');
  return parseOfficerConfig(await readFile(filePath, 'utf8'));
}

function validGmailLocalPart(value: string): boolean {
  return value.length >= 6 && value.length <= 30 && /^[a-z0-9](?:[a-z0-9.]*[a-z0-9])?$/.test(value) && !value.includes('..');
}

export const PLATOON_SENIOR_LOGIN_USERNAME = 'platoon.senior.test';

export function buildOfficerSpecs(config: Pick<OfficerProvisioningConfig, 'roles' | 'seniorEmail' | 'platoonSeniorEmail'>): OfficerSpec[] {
  if (config.roles !== OFFICER_TEST_ROLES.join(',')) fail('EXPLICIT_OFFICER_ROLE_SET_REQUIRED');
  const seniorEmail = config.seniorEmail.trim().toLowerCase();
  const platoonSeniorEmail = config.platoonSeniorEmail.trim().toLowerCase();
  const seniorMatch = seniorEmail.match(/^([a-z0-9](?:[a-z0-9.]*[a-z0-9])?)@gmail\.com$/);
  const isSyntheticPlatoonEmail = platoonSeniorEmail === 'platoon.senior.test@ncc.local.test';
  const platoonMatch = platoonSeniorEmail.match(/^([a-z0-9](?:[a-z0-9.]*[a-z0-9])?)\+ncc-test-platoon-senior@gmail\.com$/);
  if (!seniorMatch || !validGmailLocalPart(seniorMatch[1])) fail('TEST_EMAIL_CONFIG_INVALID');
  if (!isSyntheticPlatoonEmail && (!platoonMatch || !validGmailLocalPart(platoonMatch[1]))) fail('TEST_EMAIL_CONFIG_INVALID');
  if (new Set([seniorEmail, platoonSeniorEmail]).size !== 2) fail('TEST_IDENTIFIERS_MUST_BE_UNIQUE');
  if (platoonMatch && seniorMatch[1].replace(/\./g, '') === platoonMatch[1].replace(/\./g, '')) fail('TEST_GMAIL_INBOXES_MUST_BE_DISTINCT');
  return [
    { role: 'SENIOR', fullName: 'TEST Phase 4.4 Officer Senior', email: seniorEmail, regimentalNumber: 'TEST-P44O-SEN-0001', collegeRollNumber: 'TEST-P44O-ROLL-SEN-0001', emailVerified: false },
    { role: 'PLATOON_SENIOR', fullName: 'TEST Phase 4.4 Officer Platoon Senior', email: platoonSeniorEmail, regimentalNumber: PLATOON_SENIOR_LOGIN_USERNAME, collegeRollNumber: 'TEST-P44O-ROLL-PS-0001', emailVerified: false },
  ];
}

function formatOfficerCredentials(specs: OfficerSpec[], passwords: Map<'SENIOR' | 'PLATOON_SENIOR', string>): string {
  const lines = [
    'SYNTHETIC NCC PHASE 4.4 OFFICER CREDENTIALS — LOCAL SECRET FILE',
    'Use only for the explicitly configured officer test roles. Do not commit or share this file.',
    '',
  ];
  for (const spec of specs) {
    const password = passwords.get(spec.role);
    if (!password) fail('CREDENTIAL_SET_INCOMPLETE');
    const loginUsername = spec.role === 'PLATOON_SENIOR' ? spec.regimentalNumber : spec.email;
    lines.push(
      `Role: ${spec.role}`,
      `Login Username: ${loginUsername}`,
      `OTP Email: ${spec.email}`,
      `Temporary password: ${password}`,
      '',
    );
  }
  return `${lines.join('\n')}\n`;
}

function toSharedTargetConfig(config: OfficerProvisioningConfig) {
  return {
    enabled: config.enabled,
    expectedProjectRef: config.expectedProjectRef,
    databaseUrl: config.databaseUrl,
    sslRootCertPath: config.sslRootCertPath,
    roles: config.roles,
  };
}

function safeCode(error: unknown): string {
  if (error instanceof OfficerProvisioningError || error instanceof ProvisioningSafetyError) return error.safeCode;
  return 'CHECK_FAILED';
}

async function checkCredentialTarget(filePath: string): Promise<void> {
  const dirStat = await lstat(path.dirname(filePath)).catch(() => fail('PRIVATE_CREDENTIAL_DIRECTORY_REQUIRED'));
  if (!dirStat.isDirectory() || (dirStat.mode & 0o077) !== 0) fail('PRIVATE_CREDENTIAL_DIRECTORY_PERMISSIONS_REQUIRED');
  const fileStat = await lstat(filePath).catch((error: any) => {
    if (error?.code === 'ENOENT') return undefined;
    fail('CREDENTIAL_FILE_CHECK_FAILED');
  });
  if (fileStat) fail('CREDENTIAL_FILE_ALREADY_EXISTS');
}

function scopeCadetSpec() {
  return {
    role: 'CADET' as const,
    fullName: 'TEST Phase 4.4 Officer Scope Cadet',
    email: OFFICER_SCOPE_CADET_EMAIL,
    regimentalNumber: 'TEST-P44O-CDT-0001',
    collegeRollNumber: 'TEST-P44O-ROLL-CDT-0001',
    emailVerified: false,
  };
}

type ExistingRows = {
  users: Array<any>;
  platoon: any | null;
  seniorLinks: Array<any>;
  platoonSeniorLinks: Array<any>;
  drillLinks: Array<any>;
};

function validateExistingOfficerSet(rows: ExistingRows, specs: OfficerSpec[]): boolean {
  const cadetSpec = scopeCadetSpec();
  const allSpecs = [...specs, cadetSpec];
  if (rows.users.length === 0 && !rows.platoon && rows.seniorLinks.length === 0 && rows.platoonSeniorLinks.length === 0 && rows.drillLinks.length === 0) return false;
  if (rows.users.length !== allSpecs.length || !rows.platoon || rows.platoon.name !== OFFICER_TEST_PLATOON_NAME) fail('OFFICER_SET_PARTIAL_OR_CONFLICTING');
  for (const spec of allSpecs) {
    const row = rows.users.find((user) => user.email?.trim().toLowerCase() === spec.email);
    if (!row || row.fullName !== spec.fullName || row.regimentalNumber !== spec.regimentalNumber || row.collegeRollNumber !== spec.collegeRollNumber ||
      row.role !== spec.role || row.status !== 'ACTIVE' || row.emailVerified !== spec.emailVerified || row.platoonName !== OFFICER_TEST_PLATOON_NAME) {
      fail('OFFICER_SET_PARTIAL_OR_CONFLICTING');
    }
  }
  const senior = rows.users.find((user) => user.role === 'SENIOR');
  const platoonSenior = rows.users.find((user) => user.role === 'PLATOON_SENIOR');
  const cadet = rows.users.find((user) => user.role === 'CADET');
  if (rows.seniorLinks.length !== 1 || rows.seniorLinks[0].seniorId !== senior?.id || rows.seniorLinks[0].cadetId !== cadet?.id ||
      rows.platoonSeniorLinks.length !== 1 || rows.platoonSeniorLinks[0].platoonSeniorId !== platoonSenior?.id || rows.platoonSeniorLinks[0].platoonId !== rows.platoon.id ||
      rows.drillLinks.length !== 0) fail('OFFICER_ASSIGNMENTS_PARTIAL_OR_CONFLICTING');
  return true;
}

async function loadExistingOfficerRows(tx: any, specs: OfficerSpec[]): Promise<ExistingRows> {
  const allSpecs = [...specs, scopeCadetSpec()];
  const identifiers = {
    OR: [
      { email: { in: allSpecs.map((spec) => spec.email), mode: 'insensitive' } },
      ...allSpecs.map((spec) => ({ regimentalNumber: { equals: spec.regimentalNumber, mode: 'insensitive' } })),
      ...allSpecs.map((spec) => ({ collegeRollNumber: { equals: spec.collegeRollNumber, mode: 'insensitive' } })),
    ],
  };
  const [users, reservedPlatoonUsers, platoon] = await Promise.all([
    tx.user.findMany({ where: identifiers, select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, email: true, role: true, status: true, emailVerified: true, platoonName: true } }),
    tx.user.findMany({ where: { platoonName: OFFICER_TEST_PLATOON_NAME }, select: { id: true, email: true, role: true } }),
    tx.platoon.findUnique({ where: { name: OFFICER_TEST_PLATOON_NAME }, select: { id: true, name: true, description: true } }),
  ]);
  if (reservedPlatoonUsers.length > 0 && users.length === 0) fail('OFFICER_PLATOON_COLLISION');
  if (reservedPlatoonUsers.some((user: any) => !users.some((candidate: any) => candidate.id === user.id))) fail('OFFICER_PLATOON_COLLISION');
  const ids = users.map((user: any) => user.id);
  const [seniorLinks, platoonSeniorLinks, drillLinks] = await Promise.all([
    tx.seniorAssignment.findMany({ where: { OR: [{ seniorId: { in: ids } }, { cadetId: { in: ids } }] }, select: { seniorId: true, cadetId: true } }),
    tx.platoonSeniorAssignment.findMany({ where: { OR: [{ platoonSeniorId: { in: ids } }, ...(platoon ? [{ platoonId: platoon.id }] : [])] }, select: { platoonSeniorId: true, platoonId: true } }),
    tx.drillInstructorAssignment.findMany({ where: platoon ? { platoonId: platoon.id } : { platoonId: '__none__' }, select: { drillInstructorId: true, platoonId: true } }),
  ]);
  return { users, platoon, seniorLinks, platoonSeniorLinks, drillLinks };
}

function makeUserData(spec: ReturnType<typeof scopeCadetSpec> | OfficerSpec, passwordHash: string, now: Date) {
  return {
    fullName: spec.fullName,
    regimentalNumber: spec.regimentalNumber,
    collegeRollNumber: spec.collegeRollNumber,
    email: spec.email,
    phone: null,
    year: 'First Year',
    branch: 'Synthetic Test Branch',
    platoonName: OFFICER_TEST_PLATOON_NAME,
    battalion: 'Synthetic Test Battalion',
    company: 'Synthetic Test Company',
    group: 'Synthetic Test Group',
    team: null,
    enrollmentDetails: 'Synthetic officer-panel scope fixture; no real cadet data.',
    dateOfJoining: now,
    profilePhotoUrl: null,
    passwordHash,
    role: spec.role,
    status: 'ACTIVE' as const,
    emailVerified: false,
    mobileVerified: false,
    rank: spec.role === 'CADET' ? 'CDT' : 'TEST',
  };
}

export async function provisionStagingOfficerAccounts(options: {
  prisma: any;
  config: OfficerProvisioningConfig;
  schemaSnapshot: any;
  credentialsPath: string;
  passwordFactory?: () => string;
  hashPassword?: (value: string) => Promise<string>;
  credentialStore?: CredentialFileStore;
  now?: () => Date;
}): Promise<string> {
  const { prisma, config } = options;
  assertOfficerStagingTarget(toSharedTargetConfig(config));
  const specs = buildOfficerSpecs(config);
  assertSchemaSnapshot(options.schemaSnapshot);
  assertRequiredColumns(options.schemaSnapshot);
  assertRequiredEnums(options.schemaSnapshot);
  assertAssignmentSchema(options.schemaSnapshot);
  assertPhase21MigrationState(options.schemaSnapshot.phase21Migration);
  const fileStore = options.credentialStore || defaultCredentialFileStore;
  const passwordFactory = options.passwordFactory || generateTemporaryPassword;
  const hashPassword = options.hashPassword || ((value) => bcrypt.hash(value, 12));
  const now = (options.now || (() => new Date()))();
  let createdCredentialOwner: { path: string; device: number; inode: number } | undefined;
  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const existingRows = await loadExistingOfficerRows(tx, specs);
      if (validateExistingOfficerSet(existingRows, specs)) {
        return await fileStore.exists(options.credentialsPath) ? 'already-present' : 'already-present-credentials-unavailable';
      }
      const allSpecs = [...specs, scopeCadetSpec()];
      if (existingRows.users.length > 0 || existingRows.platoon) fail('OFFICER_SET_PARTIAL_OR_CONFLICTING');
      const passwords = new Map<'SENIOR' | 'PLATOON_SENIOR', string>();
      const hashes = new Map<string, string>();
      for (const spec of specs) {
        const password = passwordFactory();
        if (!password || Buffer.byteLength(password, 'utf8') > 72) fail('TEMPORARY_PASSWORD_INVALID');
        passwords.set(spec.role, password);
        hashes.set(spec.email, await hashPassword(password));
      }
      const scopePassword = randomBytes(32).toString('base64url');
      hashes.set(OFFICER_SCOPE_CADET_EMAIL, await hashPassword(scopePassword));
      createdCredentialOwner = await fileStore.createAtomic(options.credentialsPath, formatOfficerCredentials(specs, passwords));
      const platoon = await tx.platoon.create({ data: { name: OFFICER_TEST_PLATOON_NAME, description: 'Synthetic, isolated role-scope fixture for NCC officer panel acceptance.' }, select: { id: true, name: true } });
      const created = new Map<string, { id: string }>();
      for (const spec of allSpecs) {
        const user = await tx.user.create({ data: makeUserData(spec, hashes.get(spec.email)!, now), select: { id: true } });
        created.set(spec.role, user);
      }
      await tx.seniorAssignment.create({ data: { seniorId: created.get('SENIOR')!.id, cadetId: created.get('CADET')!.id } });
      await tx.platoonSeniorAssignment.create({ data: { platoonSeniorId: created.get('PLATOON_SENIOR')!.id, platoonId: platoon.id } });
      return 'created:SENIOR,PLATOON_SENIOR';
    }, { isolationLevel: 'Serializable' });
    return result;
  } catch (error) {
    if (createdCredentialOwner) {
      try { await (options.credentialStore || defaultCredentialFileStore).removeOwned(createdCredentialOwner); }
      catch { fail('CREDENTIAL_CLEANUP_FAILED'); }
    }
    if (error instanceof OfficerProvisioningError || error instanceof ProvisioningSafetyError) throw error;
    fail('OFFICER_PROVISIONING_TRANSACTION_FAILED');
  }
}

function addCheck(checks: OfficerPreflightReport['checks'], name: string, passed: boolean, success: string, failure: string): void {
  checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail: passed ? success : failure });
}

export async function runOfficerReadOnlyPreflight(options: {
  config: OfficerProvisioningConfig;
  prisma: any;
  expectedAddresses?: string[];
  validateCa?: (config: Pick<OfficerProvisioningConfig, 'sslRootCertPath'>) => Promise<void>;
  credentialsPath?: string;
}): Promise<OfficerPreflightReport> {
  const checks: OfficerPreflightReport['checks'] = [];
  const target = `${EXPECTED_DATABASE_HOST}:5432/postgres`;
  let localReady = true;
  try {
    assertOfficerStagingTarget(toSharedTargetConfig(options.config));
    buildOfficerSpecs(options.config);
    addCheck(checks, 'Pinned staging target and officer role allowlist', true, 'Exact staging project, direct TLS endpoint and two officer roles are configured.', '');
  } catch (error) {
    localReady = false;
    addCheck(checks, 'Pinned staging target and officer role allowlist', false, '', safeCode(error));
  }
  try {
    await (options.validateCa || validateRootCertificate)(options.config);
    addCheck(checks, 'TLS CA certificate', true, 'Readable CA certificate is available outside the repository.', '');
  } catch (error) {
    localReady = false;
    addCheck(checks, 'TLS CA certificate', false, '', safeCode(error));
  }
  try {
    await checkCredentialTarget(options.credentialsPath || OFFICER_CREDENTIALS_PATH);
    addCheck(checks, 'Private credential file destination', true, 'Private directory is restricted and destination does not exist.', '');
  } catch (error) {
    localReady = false;
    addCheck(checks, 'Private credential file destination', false, '', safeCode(error));
  }
  if (!localReady) return { target, checks, ready: false };

  let expectedAddresses: string[];
  try {
    expectedAddresses = options.expectedAddresses || await resolveExpectedStagingAddresses();
    if (!expectedAddresses.length) fail('STAGING_DATABASE_DNS_IDENTITY_UNAVAILABLE');
    addCheck(checks, 'Pinned host DNS identity', true, 'The pinned database hostname resolves.', '');
  } catch (error) {
    addCheck(checks, 'Pinned host DNS identity', false, '', safeCode(error));
    return { target, checks, ready: false };
  }

  try {
    await options.prisma.$transaction(async (tx: any) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      addCheck(checks, 'Read-only transaction', true, 'PostgreSQL transaction is explicitly READ ONLY.', '');
      const identity = await readRuntimeIdentity(tx);
      try {
        assertRuntimeDatabaseIdentity(identity, expectedAddresses);
        addCheck(checks, 'Database, role, address, port, version and TLS', true, 'Connected identity matches the pinned PostgreSQL 17 staging endpoint with TLS.', '');
      } catch (error) {
        addCheck(checks, 'Database, role, address, port, version and TLS', false, '', safeCode(error));
        return;
      }
      const snapshot = await readSchemaSnapshot(tx);
      try { assertSchemaSnapshot(snapshot); assertRequiredColumns(snapshot); assertRequiredEnums(snapshot); assertAssignmentSchema(snapshot); assertPhase21MigrationState(snapshot.phase21Migration); }
      catch (error) {
        addCheck(checks, 'Schema, enums, assignments and migration state', false, '', safeCode(error));
        return;
      }
      addCheck(checks, 'Schema, enums, assignments and migration state', true, 'Login OTP fields, officer roles, assignment tables and migration state are compatible.', '');
      const specs = buildOfficerSpecs(options.config);
      const rows = await loadExistingOfficerRows(tx, specs);
      try {
        const complete = validateExistingOfficerSet(rows, specs);
        if (complete) fail('OFFICER_SET_ALREADY_EXISTS_NO_RESET');
        addCheck(checks, 'Email, identifier and platoon collision checks', true, 'No conflicting synthetic users, platoon or assignment records exist.', '');
      } catch (error) {
        addCheck(checks, 'Email, identifier and platoon collision checks', false, '', safeCode(error));
      }
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if (!checks.some((check) => check.name === 'Read-only transaction')) addCheck(checks, 'Read-only transaction', false, '', safeCode(error));
  }
  const requiredChecks = [
    'Pinned staging target and officer role allowlist',
    'TLS CA certificate',
    'Private credential file destination',
    'Pinned host DNS identity',
    'Read-only transaction',
    'Database, role, address, port, version and TLS',
    'Schema, enums, assignments and migration state',
    'Email, identifier and platoon collision checks',
  ];
  const ready = requiredChecks.every((name) => checks.some((check) => check.name === name && check.status === 'PASS')) &&
    checks.every((check) => check.status === 'PASS');
  return { target, checks, ready };
}

function printPreflight(report: OfficerPreflightReport): void {
  for (const check of report.checks) console.log(`[${check.status}] ${check.name}: ${check.detail}`);
  console.log(`[TARGET] ${report.target}`);
  console.log(`[VERDICT] ${report.ready ? 'READY FOR TWO-OFFICER PROVISIONING' : 'NOT READY'}`);
}

async function cli(args = process.argv.slice(2)): Promise<void> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--preflight-only')) fail('CLI_ARGUMENTS_INVALID');
  const config = await loadOfficerConfig();
  assertNoEnvironmentProvisioningOverrides(process.env);
  assertOfficerStagingTarget(toSharedTargetConfig(config));
  await validateRootCertificate(config);
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    const report = await runOfficerReadOnlyPreflight({ config, prisma, credentialsPath: OFFICER_CREDENTIALS_PATH });
    printPreflight(report);
    if (!report.ready || args[0] === '--preflight-only') {
      if (!report.ready) process.exitCode = 1;
      return;
    }
    const snapshot = await readSchemaSnapshot(prisma);
    assertSchemaSnapshot(snapshot);
    const result = await provisionStagingOfficerAccounts({ prisma, config, schemaSnapshot: snapshot, credentialsPath: OFFICER_CREDENTIALS_PATH });
    console.log(`[${result.startsWith('created:') ? 'CREATED' : 'UNCHANGED'}] ${result.replace('created:', '')}`);
    if (result === 'already-present-credentials-unavailable') console.log('Existing complete synthetic officer set has no recoverable credential file; no password was reset.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  cli().catch((error: unknown) => {
    const code = safeCode(error);
    console.error(`[BLOCKED] ${code}`);
    process.exitCode = 1;
  });
}
