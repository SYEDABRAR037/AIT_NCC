import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, chmod, link, lstat, open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

export const EXPECTED_PROJECT_REF = 'dxsgmrvdkydyxxzwxtoy';
export const EXPECTED_DATABASE_HOST = `db.${EXPECTED_PROJECT_REF}.supabase.co`;
export const SYNTHETIC_PLATOON_NAME = 'TEST-PHASE44-PWA';
export const PHASE_21_MIGRATION = '20261207120000_application_correction_and_platoon_separation';
export const CONFIG_PATH = path.resolve(__dirname, '../../.local/staging-provisioning.env');
export const CREDENTIALS_PATH = path.resolve(__dirname, '../../.local/staging-test-credentials.txt');
const REPOSITORY_ROOT = path.resolve(__dirname, '../../..');

export const STAGING_TEST_ROLES = ['CADET', 'SENIOR', 'PLATOON_SENIOR', 'DRILL_INSTRUCTOR'] as const;
export type TestRole = typeof STAGING_TEST_ROLES[number] | 'ADMIN_ANO';
export type AccountSpec = {
  role: TestRole;
  fullName: string;
  email: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  emailVerified: boolean;
};

export class ProvisioningSafetyError extends Error {
  constructor(public readonly safeCode: string) {
    super(safeCode);
    this.name = 'ProvisioningSafetyError';
  }
}

export type StagingProvisioningConfig = {
  enabled: string;
  expectedProjectRef: string;
  databaseUrl: string;
  sslRootCertPath: string;
  roles: string;
  emails: Record<string, string>;
};

export type SchemaSnapshot = {
  columns: Array<{ tableName: string; columnName: string }>;
  uniqueIndexes: Array<{ tableName: string; indexDefinition: string }>;
  foreignKeys: Array<{ tableName: string; constraintDefinition: string }>;
  enumValues: Array<{ enumName: string; value: string }>;
  phase21Migration: Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>;
  migrationLedgerAvailable: boolean;
};

export type RuntimeDatabaseIdentity = {
  databaseName: string;
  currentUser: string;
  currentSchema: string | null;
  serverAddress: string | null;
  serverPort: number | null;
  versionNum: number;
  usingTls: boolean;
};

export type CredentialFileOwner = { path: string; device: number; inode: number };
export type CredentialFileStore = {
  exists(filePath: string): Promise<boolean>;
  createAtomic(filePath: string, contents: string): Promise<CredentialFileOwner>;
  removeOwned(owner: CredentialFileOwner): Promise<void>;
};

const REQUIRED_CONFIG_KEYS = [
  'NCC_STAGING_PROVISIONING_ENABLED', 'NCC_STAGING_EXPECTED_PROJECT_REF',
  'NCC_STAGING_DATABASE_URL', 'NCC_STAGING_SSL_ROOT_CERT', 'NCC_STAGING_TEST_ROLES',
  'NCC_STAGING_TEST_EMAIL_CADET', 'NCC_STAGING_TEST_EMAIL_SENIOR',
  'NCC_STAGING_TEST_EMAIL_PLATOON_SENIOR', 'NCC_STAGING_TEST_EMAIL_DRILL_INSTRUCTOR',
] as const;
const FORBIDDEN_ENV_CONFIG_KEYS = new Set<string>([...REQUIRED_CONFIG_KEYS, 'DATABASE_URL', 'DIRECT_URL']);

const REQUIRED_COLUMNS: Record<string, string[]> = {
  User: [
    'id', 'fullName', 'regimentalNumber', 'collegeRollNumber', 'email', 'phone', 'year', 'branch',
    'platoonName', 'battalion', 'company', 'group', 'team', 'enrollmentDetails', 'dateOfJoining',
    'profilePhotoUrl', 'passwordHash', 'role', 'status', 'emailVerified', 'mobileVerified', 'rank',
    'digitalIdToken', 'createdAt', 'updatedAt',
  ],
  Platoon: ['id', 'name', 'description', 'createdAt'],
  SeniorAssignment: ['id', 'seniorId', 'cadetId', 'assignedAt'],
  PlatoonSeniorAssignment: ['id', 'platoonSeniorId', 'platoonId', 'assignedAt'],
  DrillInstructorAssignment: ['id', 'drillInstructorId', 'platoonId', 'assignedAt'],
  OtpChallenge: [
    'id', 'purpose', 'userId', 'destination', 'otpHash', 'expiresAt', 'verifiedAt', 'proofExpiresAt',
    'consumedAt', 'attemptCount', 'sendCount', 'rememberMe', 'lastSentAt', 'createdAt',
  ],
};

const REQUIRED_ENUMS: Record<string, string[]> = {
  Role: [...STAGING_TEST_ROLES, 'ADMIN_ANO'],
  AccountStatus: ['ACTIVE'],
  OtpPurpose: ['REGISTRATION_EMAIL'],
};

function fail(code: string): never { throw new ProvisioningSafetyError(code); }

function rejectDuplicateConfigKeys(contents: string): void {
  const seen = new Set<string>();
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=/);
    if (!match) continue;
    if (seen.has(match[1])) fail('LOCAL_CONFIG_DUPLICATE_KEY');
    seen.add(match[1]);
  }
}

export function parsePrivateConfig(contents: string): StagingProvisioningConfig {
  rejectDuplicateConfigKeys(contents);
  const parsed = dotenv.parse(contents);
  const allowed = new Set<string>(REQUIRED_CONFIG_KEYS);
  if (Object.keys(parsed).some((key) => !allowed.has(key))) fail('LOCAL_CONFIG_CONTAINS_UNEXPECTED_KEY');
  if (REQUIRED_CONFIG_KEYS.some((key) => !parsed[key]?.trim())) fail('LOCAL_CONFIG_VALUE_REQUIRED');
  if (parsed.NCC_STAGING_EXPECTED_PROJECT_REF !== EXPECTED_PROJECT_REF) fail('EXPECTED_STAGING_PROJECT_MISMATCH');
  const emails = {
    CADET: parsed.NCC_STAGING_TEST_EMAIL_CADET,
    SENIOR: parsed.NCC_STAGING_TEST_EMAIL_SENIOR,
    PLATOON_SENIOR: parsed.NCC_STAGING_TEST_EMAIL_PLATOON_SENIOR,
    DRILL_INSTRUCTOR: parsed.NCC_STAGING_TEST_EMAIL_DRILL_INSTRUCTOR,
  };
  return {
    enabled: parsed.NCC_STAGING_PROVISIONING_ENABLED,
    expectedProjectRef: parsed.NCC_STAGING_EXPECTED_PROJECT_REF,
    databaseUrl: parsed.NCC_STAGING_DATABASE_URL,
    sslRootCertPath: parsed.NCC_STAGING_SSL_ROOT_CERT,
    roles: parsed.NCC_STAGING_TEST_ROLES,
    emails,
  };
}

/** The private file is the sole configuration source; inherited values are rejected, never merged. */
export function assertNoEnvironmentProvisioningOverrides(environment: NodeJS.ProcessEnv): void {
  const conflictingKey = Object.keys(environment).find((key) =>
    FORBIDDEN_ENV_CONFIG_KEYS.has(key) || key.startsWith('NCC_STAGING_'));
  if (conflictingKey) fail('INHERITED_PROVISIONING_CONFIGURATION_REJECTED');
}

export async function loadPrivateConfig(filePath = CONFIG_PATH): Promise<StagingProvisioningConfig> {
  const directoryPath = path.dirname(filePath);
  const dirStat = await lstat(directoryPath).catch(() => fail('PRIVATE_CONFIG_DIRECTORY_REQUIRED'));
  const configStat = await lstat(filePath).catch(() => fail('PRIVATE_CONFIG_FILE_REQUIRED'));
  if ((dirStat.mode & 0o077) !== 0 || !dirStat.isDirectory()) fail('PRIVATE_CONFIG_DIRECTORY_PERMISSIONS_REQUIRED');
  if ((configStat.mode & 0o077) !== 0 || !configStat.isFile()) fail('PRIVATE_CONFIG_FILE_PERMISSIONS_REQUIRED');
  return parsePrivateConfig(await readFile(filePath, 'utf8'));
}

function assertPinnedStagingDatabaseTarget(
  config: Pick<StagingProvisioningConfig, 'enabled' | 'expectedProjectRef' | 'databaseUrl' | 'sslRootCertPath' | 'roles'>,
  requiredRoles: string,
): URL {
  if (config.enabled !== 'true') fail('EXPLICIT_STAGING_FLAG_REQUIRED');
  if (config.expectedProjectRef !== EXPECTED_PROJECT_REF) fail('EXPECTED_STAGING_PROJECT_MISMATCH');
  if (config.roles !== requiredRoles) fail('EXPLICIT_NON_ADMIN_ROLE_SET_REQUIRED');
  if (!path.isAbsolute(config.sslRootCertPath)) fail('STAGING_TLS_ROOT_CERT_REQUIRED');

  let url: URL;
  try { url = new URL(config.databaseUrl); } catch { return fail('STAGING_DATABASE_URL_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== EXPECTED_DATABASE_HOST || url.hash !== '' ||
      url.port !== '5432' || url.pathname !== '/postgres' || url.username !== 'postgres' || !url.password) {
    fail('DATABASE_PROJECT_IDENTITY_UNVERIFIED_OR_NOT_STAGING');
  }
  const entries = [...url.searchParams.entries()];
  const names = entries.map(([key]) => key.toLowerCase());
  if (new Set(names).size !== names.length) fail('STAGING_SSL_PARAMETER_DUPLICATE');
  const allowed = new Set(['sslmode', 'sslaccept', 'sslrootcert']);
  if (names.some((key) => !allowed.has(key))) fail('STAGING_DATABASE_URL_PARAMETER_NOT_ALLOWED');
  if (url.searchParams.get('sslmode') !== 'require' || url.searchParams.get('sslaccept') !== 'strict' ||
      path.resolve(url.searchParams.get('sslrootcert') || '') !== path.resolve(config.sslRootCertPath)) {
    fail('STAGING_TLS_CERTIFICATE_AND_HOST_VALIDATION_REQUIRED');
  }
  return url;
}

export function assertStagingTarget(config: StagingProvisioningConfig): URL {
  return assertPinnedStagingDatabaseTarget(config, STAGING_TEST_ROLES.join(','));
}

export function assertOfficerStagingTarget(config: Pick<StagingProvisioningConfig, 'enabled' | 'expectedProjectRef' | 'databaseUrl' | 'sslRootCertPath' | 'roles'>): URL {
  return assertPinnedStagingDatabaseTarget(config, 'SENIOR,PLATOON_SENIOR');
}

export async function validateRootCertificate(config: Pick<StagingProvisioningConfig, 'sslRootCertPath'>): Promise<void> {
  const rootCert = await realpath(config.sslRootCertPath).catch(() => fail('STAGING_TLS_ROOT_CERT_UNREADABLE'));
  const repo = await realpath(REPOSITORY_ROOT).catch(() => REPOSITORY_ROOT);
  if (rootCert === repo || rootCert.startsWith(`${repo}${path.sep}`)) fail('STAGING_TLS_ROOT_CERT_MUST_BE_LOCAL_PRIVATE_ASSET');
  const certStat = await stat(rootCert).catch(() => fail('STAGING_TLS_ROOT_CERT_UNREADABLE'));
  if (!certStat.isFile() || certStat.size === 0) fail('STAGING_TLS_ROOT_CERT_UNREADABLE');
  await access(rootCert, fsConstants.R_OK).catch(() => fail('STAGING_TLS_ROOT_CERT_UNREADABLE'));
}

export function assertNoSharedStagingAdmin(specs: AccountSpec[]): void {
  if (specs.some((spec) => spec.role === 'ADMIN_ANO')) fail('ADMIN_ANO_REQUIRES_DEDICATED_SANITIZED_DATABASE');
}

export function buildAccountSpecs(emails: Record<string, string>, roles = STAGING_TEST_ROLES as readonly TestRole[]): AccountSpec[] {
  const definitions: Record<string, Omit<AccountSpec, 'email'>> = {
    CADET: { role: 'CADET', fullName: 'TEST Phase 4.4 CADET', regimentalNumber: 'TEST-P44-0001', collegeRollNumber: 'TEST-P44-ROLL-0001', emailVerified: true },
    SENIOR: { role: 'SENIOR', fullName: 'TEST Phase 4.4 SENIOR', regimentalNumber: 'TEST-P44-0002', collegeRollNumber: 'TEST-P44-ROLL-0002', emailVerified: false },
    PLATOON_SENIOR: { role: 'PLATOON_SENIOR', fullName: 'TEST Phase 4.4 PLATOON SENIOR', regimentalNumber: 'TEST-P44-0003', collegeRollNumber: 'TEST-P44-ROLL-0003', emailVerified: false },
    DRILL_INSTRUCTOR: { role: 'DRILL_INSTRUCTOR', fullName: 'TEST Phase 4.4 DRILL INSTRUCTOR', regimentalNumber: 'TEST-P44-0004', collegeRollNumber: 'TEST-P44-ROLL-0004', emailVerified: false },
    ADMIN_ANO: { role: 'ADMIN_ANO', fullName: 'TEST Phase 4.4 ADMIN ANO', regimentalNumber: 'TEST-P44-0005', collegeRollNumber: 'TEST-P44-ROLL-0005', emailVerified: false },
  };
  const selected = [...roles];
  if (selected.length !== STAGING_TEST_ROLES.length || STAGING_TEST_ROLES.some((role) => !selected.includes(role)) || selected.some((role) => !STAGING_TEST_ROLES.includes(role as any))) {
    fail('EXPLICIT_NON_ADMIN_ROLE_SET_REQUIRED');
  }
  let sharedGmailUsername: string | undefined;
  let seniorGmailUsername: string | undefined;
  const specs = selected.map((role) => {
    const configuredEmail = emails[role];
    if (typeof configuredEmail !== 'string') fail('TEST_EMAIL_CONFIG_INVALID');
    const email = configuredEmail.trim().toLowerCase();
    if (!email.endsWith('@gmail.com')) fail('TEST_EMAIL_CONFIG_INVALID');
    if (role === 'SENIOR') {
      const seniorMatch = email.match(/^([a-z0-9](?:[a-z0-9.]*[a-z0-9])?)@gmail\.com$/);
      if (!seniorMatch) fail('TEST_EMAIL_CONFIG_INVALID');
      seniorGmailUsername = seniorMatch[1];
      if (!isValidGmailUsername(seniorGmailUsername)) fail('TEST_EMAIL_CONFIG_INVALID');
    } else {
      const match = email.match(/^([a-z0-9](?:[a-z0-9.]*[a-z0-9])?)\+(ncc-test-(?:cadet|platoon-senior|drill-instructor))@gmail\.com$/);
      if (!match) fail('TEST_EMAIL_CONFIG_INVALID');
      const [, gmailUsername, aliasSuffix] = match;
      if (!isValidGmailUsername(gmailUsername)) fail('TEST_EMAIL_CONFIG_INVALID');
      const expectedSuffix = `ncc-test-${role.toLowerCase().replace('_', '-')}`;
      if (aliasSuffix !== expectedSuffix) fail('TEST_EMAIL_CONFIG_INVALID');
      if (sharedGmailUsername && sharedGmailUsername !== gmailUsername) fail('TEST_GMAIL_USERNAME_MISMATCH');
      sharedGmailUsername = gmailUsername;
    }
    return { ...definitions[role], email } as AccountSpec;
  });
  if (sharedGmailUsername && seniorGmailUsername && sharedGmailUsername.replace(/\./g, '') === seniorGmailUsername.replace(/\./g, '')) {
    fail('TEST_GMAIL_INBOXES_MUST_BE_DISTINCT');
  }
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!unique(specs.map((item) => item.email)) || !unique(specs.map((item) => item.regimentalNumber)) || !unique(specs.map((item) => item.collegeRollNumber))) fail('TEST_IDENTIFIERS_MUST_BE_UNIQUE');
  return specs;
}

function isValidGmailUsername(username: string): boolean {
  return username.length >= 6 && username.length <= 30 && !username.includes('..');
}

export function generateTemporaryPassword(): string {
  return `Ncc!${randomBytes(24).toString('base64url')}9a`;
}

export function formatCredentials(specs: AccountSpec[], passwords: Map<TestRole, string>): string {
  const lines = [
    'SYNTHETIC NCC PWA TEST ACCOUNTS — LOCAL SECRET FILE',
    'Use only for the explicitly configured test roles. Do not commit or share this file.',
    '',
  ];
  for (const spec of specs) {
    const password = passwords.get(spec.role);
    if (!password) fail('CREDENTIAL_SET_INCOMPLETE');
    lines.push(`Role: ${spec.role}`, `Email: ${spec.email}`, `Temporary password: ${password}`, '');
  }
  return `${lines.join('\n')}\n`;
}

export function assertSchemaSnapshot(snapshot: SchemaSnapshot): void {
  if (!snapshot.migrationLedgerAvailable) fail('STAGING_MIGRATION_LEDGER_UNAVAILABLE');
  assertSchemaContract(snapshot);
  assertAssignmentSchema(snapshot);
  assertPhase21MigrationState(snapshot.phase21Migration);
}

export function assertSchemaContract(snapshot: SchemaSnapshot): void {
  assertRequiredColumns(snapshot);
  assertRequiredEnums(snapshot);
}

export function assertRequiredColumns(snapshot: SchemaSnapshot): void {
  const columns = new Set(snapshot.columns.map(({ tableName, columnName }) => `${tableName}.${columnName}`));
  for (const [table, fields] of Object.entries(REQUIRED_COLUMNS)) {
    if (fields.some((field) => !columns.has(`${table}.${field}`))) fail('STAGING_SCHEMA_MISSING_REQUIRED_BASELINE_COLUMN');
  }
}

export function assertAssignmentSchema(snapshot: SchemaSnapshot): void {
  const columns = new Set(snapshot.columns.map(({ tableName, columnName }) => `${tableName}.${columnName}`));
  for (const table of ['SeniorAssignment', 'PlatoonSeniorAssignment', 'DrillInstructorAssignment']) {
    if (REQUIRED_COLUMNS[table].some((field) => !columns.has(`${table}.${field}`))) fail('STAGING_ASSIGNMENT_SCHEMA_INVALID');
  }
  const normalizedIndex = (index: string) => index.replace(/"/g, '').replace(/\s+/g, ' ').toLowerCase();
  const hasUniqueIndex = (table: string, columnList: string) => snapshot.uniqueIndexes.some(({ tableName, indexDefinition }) =>
    tableName === table && normalizedIndex(indexDefinition).includes(`create unique index`) &&
    normalizedIndex(indexDefinition).includes(`on public.${table.toLowerCase()} using btree (${columnList.toLowerCase()})`));
  const requiredUniqueIndexes = [
    ['User', 'email'], ['User', 'regimentalNumber'], ['User', 'collegeRollNumber'], ['Platoon', 'name'],
    ['SeniorAssignment', 'cadetId'], ['PlatoonSeniorAssignment', 'platoonSeniorId, platoonId'],
    ['DrillInstructorAssignment', 'drillInstructorId, platoonId'],
  ];
  if (requiredUniqueIndexes.some(([table, fields]) => !hasUniqueIndex(table, fields))) fail('STAGING_ASSIGNMENT_SCHEMA_INVALID');

  const normalizedForeignKey = (definition: string) => definition.replace(/"/g, '').replace(/\s+/g, ' ').toLowerCase();
  const hasForeignKey = (table: string, sourceColumn: string, targetTable: string) => snapshot.foreignKeys.some((foreignKey) =>
    foreignKey.tableName === table && normalizedForeignKey(foreignKey.constraintDefinition)
      .includes(`foreign key (${sourceColumn.toLowerCase()}) references ${targetTable.toLowerCase()}(id)`));
  const requiredForeignKeys = [
    ['SeniorAssignment', 'seniorId', 'User'], ['SeniorAssignment', 'cadetId', 'User'],
    ['PlatoonSeniorAssignment', 'platoonSeniorId', 'User'], ['PlatoonSeniorAssignment', 'platoonId', 'Platoon'],
    ['DrillInstructorAssignment', 'drillInstructorId', 'User'], ['DrillInstructorAssignment', 'platoonId', 'Platoon'],
  ];
  if (requiredForeignKeys.some(([table, source, target]) => !hasForeignKey(table, source, target))) fail('STAGING_ASSIGNMENT_SCHEMA_INVALID');
}

export function assertRequiredEnums(snapshot: SchemaSnapshot): void {
  const values = new Set(snapshot.enumValues.map(({ enumName, value }) => `${enumName}.${value}`));
  for (const [name, requiredValues] of Object.entries(REQUIRED_ENUMS)) {
    if (requiredValues.some((value) => !values.has(`${name}.${value}`))) fail('STAGING_SCHEMA_MISSING_REQUIRED_ENUM_VALUE');
  }
}

export function assertPhase21MigrationState(rows: SchemaSnapshot['phase21Migration']): 'missing' | 'rolled-back' {
  if (rows.length === 0) return 'missing';
  if (rows.length > 1) fail('PHASE_21_MIGRATION_STATE_AMBIGUOUS');
  const row = rows[0];
  if (row.finished_at && row.rolled_back_at) fail('PHASE_21_MIGRATION_STATE_AMBIGUOUS');
  if (!row.finished_at && !row.rolled_back_at) fail('PHASE_21_MIGRATION_INCOMPLETE');
  if (row.finished_at) fail('PHASE_21_MIGRATION_ALREADY_APPLIED');
  return 'rolled-back';
}

function normalizeAddress(address: string): string {
  return address.toLowerCase().replace(/^::ffff:/, '');
}

export function assertRuntimeDatabaseIdentity(identity: RuntimeDatabaseIdentity, expectedAddresses?: string[]): void {
  if (identity.databaseName !== 'postgres' || identity.currentUser !== 'postgres' || identity.currentSchema !== 'public' ||
      !identity.serverAddress || identity.serverPort !== 5432 || !identity.usingTls) fail('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH');
  if (!Number.isInteger(identity.versionNum) || Math.floor(identity.versionNum / 10000) !== 17) fail('STAGING_POSTGRESQL_17_REQUIRED');
  if (expectedAddresses && !expectedAddresses.map(normalizeAddress).includes(normalizeAddress(identity.serverAddress))) fail('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH');
}

export const defaultCredentialFileStore: CredentialFileStore = {
  async exists(filePath) {
    try {
      const fileStat = await lstat(filePath);
      return fileStat.isFile() && (fileStat.mode & 0o077) === 0;
    } catch (error: any) { if (error?.code === 'ENOENT') return false; fail('CREDENTIAL_FILE_CHECK_FAILED'); }
  },
  async createAtomic(filePath, contents) {
    const directory = path.dirname(filePath);
    const directoryStat = await stat(directory).catch(() => fail('PRIVATE_CREDENTIAL_DIRECTORY_REQUIRED'));
    if (!directoryStat.isDirectory() || (directoryStat.mode & 0o077) !== 0) fail('PRIVATE_CREDENTIAL_DIRECTORY_PERMISSIONS_REQUIRED');
    const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`);
    let tempCreated = false;
    let finalOwner: CredentialFileOwner | undefined;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporaryPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      tempCreated = true;
      await handle.writeFile(contents, { encoding: 'utf8' });
      await handle.sync();
      await handle.close();
      handle = undefined;
      await chmod(temporaryPath, 0o600);
      const tempStat = await lstat(temporaryPath);
      if (!tempStat.isFile() || (tempStat.mode & 0o077) !== 0) fail('CREDENTIAL_FILE_WRITE_FAILED');
      await link(temporaryPath, filePath); // atomic, fails if destination already exists
      finalOwner = { path: filePath, device: tempStat.dev, inode: tempStat.ino };
      await unlink(temporaryPath);
      return finalOwner;
    } catch {
      if (handle) try { await handle.close(); } catch { /* preserve safe write failure classification */ }
      let cleanupFailed = false;
      if (tempCreated) try { await unlink(temporaryPath); } catch (error: any) { if (error?.code !== 'ENOENT') cleanupFailed = true; }
      if (finalOwner) try { await removeCredentialFileOwnedBy(finalOwner); } catch { cleanupFailed = true; }
      if (cleanupFailed) fail('CREDENTIAL_CLEANUP_FAILED');
      fail('CREDENTIAL_FILE_WRITE_FAILED');
    }
  },
  async removeOwned(owner) { await removeCredentialFileOwnedBy(owner); },
};

async function removeCredentialFileOwnedBy(owner: CredentialFileOwner): Promise<void> {
  const current = await lstat(owner.path);
  if (current.dev !== owner.device || current.ino !== owner.inode) fail('CREDENTIAL_FILE_OWNERSHIP_CHANGED');
  await unlink(owner.path);
}

function detectReservedPlatoonCollision(users: Array<any>, specs: AccountSpec[]): void {
  const isExpectedSyntheticIdentity = (user: any) => specs.some((spec) => user.email.toLowerCase() === spec.email &&
    user.fullName === spec.fullName && user.regimentalNumber === spec.regimentalNumber && user.collegeRollNumber === spec.collegeRollNumber &&
    user.role === spec.role && user.status === 'ACTIVE' && user.emailVerified === spec.emailVerified);
  if (users.some((user) => !isExpectedSyntheticIdentity(user))) fail('SYNTHETIC_PLATOON_NAME_COLLISION');
}

function isExpectedSyntheticUser(user: any, spec: AccountSpec): boolean {
  return user.email?.trim().toLowerCase() === spec.email && user.fullName === spec.fullName &&
    user.regimentalNumber === spec.regimentalNumber && user.collegeRollNumber === spec.collegeRollNumber &&
    user.role === spec.role && user.status === 'ACTIVE' && user.emailVerified === spec.emailVerified &&
    user.platoonName === SYNTHETIC_PLATOON_NAME;
}

function validateExistingSet(existing: any[], specs: AccountSpec[], assignments: { senior: any[]; platoonSenior: any[]; drillInstructor: any[]; platoon: any | null }): boolean {
  if (existing.length === 0) return false;
  if (existing.length !== specs.length) fail('SYNTHETIC_ACCOUNT_SET_PARTIAL_OR_CONFLICTING');
  for (const spec of specs) {
    const row = existing.find((item) => item.email.toLowerCase() === spec.email);
    if (!row || row.fullName !== spec.fullName || row.regimentalNumber !== spec.regimentalNumber || row.collegeRollNumber !== spec.collegeRollNumber ||
        row.role !== spec.role || row.status !== 'ACTIVE' || row.emailVerified !== spec.emailVerified || row.platoonName !== SYNTHETIC_PLATOON_NAME) {
      fail('SYNTHETIC_ACCOUNT_SET_PARTIAL_OR_CONFLICTING');
    }
  }
  const byRole = (role: TestRole) => existing.find((item) => item.role === role)?.id;
  if (!assignments.platoon || assignments.platoon.name !== SYNTHETIC_PLATOON_NAME ||
      assignments.senior.length !== 1 || assignments.senior[0].seniorId !== byRole('SENIOR') || assignments.senior[0].cadetId !== byRole('CADET') ||
      assignments.platoonSenior.length !== 1 || assignments.platoonSenior[0].platoonSeniorId !== byRole('PLATOON_SENIOR') || assignments.platoonSenior[0].platoonId !== assignments.platoon.id ||
      assignments.drillInstructor.length !== 1 || assignments.drillInstructor[0].drillInstructorId !== byRole('DRILL_INSTRUCTOR') || assignments.drillInstructor[0].platoonId !== assignments.platoon.id) {
    fail('SYNTHETIC_ACCOUNT_ASSIGNMENTS_PARTIAL_OR_CONFLICTING');
  }
  return true;
}

type ProvisionOptions = {
  prisma: any;
  config: StagingProvisioningConfig;
  schemaSnapshot: SchemaSnapshot;
  credentialsPath: string;
  passwordFactory?: () => string;
  hashPassword?: (cleartext: string) => Promise<string>;
  credentialStore?: CredentialFileStore;
  now?: () => Date;
};

export async function provisionSyntheticStagingAccounts(options: ProvisionOptions): Promise<string> {
  const { prisma, config, schemaSnapshot } = options;
  assertStagingTarget(config);
  assertSchemaSnapshot(schemaSnapshot);
  const specs = buildAccountSpecs(config.emails);
  assertNoSharedStagingAdmin(specs);
  const fileStore = options.credentialStore || defaultCredentialFileStore;
  const passwordFactory = options.passwordFactory || generateTemporaryPassword;
  const hashPassword = options.hashPassword || ((password) => bcrypt.hash(password, 12));
  const now = (options.now || (() => new Date()))();
  let createdCredentialOwner: CredentialFileOwner | undefined;
  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const emails = specs.map((spec) => spec.email);
      const [existing, reservedPlatoonUsers] = await Promise.all([
        tx.user.findMany({
          where: { OR: [
            { email: { in: emails, mode: 'insensitive' } },
            { regimentalNumber: { in: specs.map((spec) => spec.regimentalNumber) } },
            { collegeRollNumber: { in: specs.map((spec) => spec.collegeRollNumber) } },
          ] },
          select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, email: true, role: true, status: true, emailVerified: true, platoonName: true },
        }),
        tx.user.findMany({ where: { platoonName: SYNTHETIC_PLATOON_NAME }, select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, email: true, role: true, status: true, emailVerified: true } }),
      ]);
      const seniorSpec = specs.find((spec) => spec.role === 'SENIOR')!;
      const seniorEmailCollision = existing.some((user: any) =>
        user.email?.trim().toLowerCase() === seniorSpec.email && !isExpectedSyntheticUser(user, seniorSpec));
      if (seniorEmailCollision) fail('SENIOR_EMAIL_ALREADY_IN_USE');
      detectReservedPlatoonCollision(reservedPlatoonUsers, specs);
      const platoon = await tx.platoon.findUnique({ where: { name: SYNTHETIC_PLATOON_NAME }, select: { id: true, name: true, description: true } });
      if (existing.length > 0 || platoon) {
        if ((existing.length > 0 && existing.length !== specs.length) || (existing.length === 0 && platoon)) fail('SYNTHETIC_ACCOUNT_SET_PARTIAL_OR_CONFLICTING');
        const ids = existing.map((user: any) => user.id);
        const assignments = {
          platoon,
          senior: await tx.seniorAssignment.findMany({ where: { OR: [{ seniorId: { in: ids } }, { cadetId: { in: ids } }] }, select: { seniorId: true, cadetId: true } }),
          platoonSenior: await tx.platoonSeniorAssignment.findMany({ where: { OR: [{ platoonSeniorId: { in: ids } }, ...(platoon ? [{ platoonId: platoon.id }] : [])] }, select: { platoonSeniorId: true, platoonId: true } }),
          drillInstructor: await tx.drillInstructorAssignment.findMany({ where: { OR: [{ drillInstructorId: { in: ids } }, ...(platoon ? [{ platoonId: platoon.id }] : [])] }, select: { drillInstructorId: true, platoonId: true } }),
        };
        if (validateExistingSet(existing, specs, assignments)) {
          return await fileStore.exists(options.credentialsPath) ? 'already-present' : 'already-present-credentials-unavailable';
        }
      }

      const cadet = specs.find((spec) => spec.role === 'CADET')!;
      const proof = await tx.otpChallenge.findFirst({
        where: { purpose: 'REGISTRATION_EMAIL', destination: cadet.email, userId: null, otpHash: null, verifiedAt: { not: null, lte: now }, proofExpiresAt: { gt: now }, consumedAt: null },
        orderBy: { createdAt: 'desc' }, select: { id: true },
      });
      if (!proof) fail('CURRENT_CADET_EMAIL_VERIFICATION_PROOF_REQUIRED');

      const passwords = new Map<TestRole, string>();
      const hashes = new Map<TestRole, string>();
      for (const spec of specs) {
        const password = passwordFactory();
        if (!password || Buffer.byteLength(password, 'utf8') > 72) fail('TEMPORARY_PASSWORD_INVALID');
        passwords.set(spec.role, password);
        hashes.set(spec.role, await hashPassword(password));
      }
      createdCredentialOwner = await fileStore.createAtomic(options.credentialsPath, formatCredentials(specs, passwords));

      const proofConsumed = await tx.otpChallenge.updateMany({
        where: { id: proof.id, purpose: 'REGISTRATION_EMAIL', destination: cadet.email, userId: null, otpHash: null, verifiedAt: { not: null, lte: now }, proofExpiresAt: { gt: now }, consumedAt: null },
        data: { consumedAt: now },
      });
      if (proofConsumed.count !== 1) fail('CADET_EMAIL_VERIFICATION_PROOF_CONFLICT');

      const syntheticPlatoon = await tx.platoon.create({ data: { name: SYNTHETIC_PLATOON_NAME, description: 'Synthetic isolated scope for NCC Phase 4.4 acceptance tests.' }, select: { id: true, name: true } });
      const created = new Map<TestRole, { id: string }>();
      for (const spec of specs) {
        const user = await tx.user.create({
          data: {
            fullName: spec.fullName, regimentalNumber: spec.regimentalNumber, collegeRollNumber: spec.collegeRollNumber,
            email: spec.email, phone: null, year: 'First Year', branch: 'Synthetic Test Branch', platoonName: SYNTHETIC_PLATOON_NAME,
            battalion: 'Synthetic Test Battalion', company: 'Synthetic Test Company', group: 'Synthetic Test Group',
            team: null, enrollmentDetails: 'Synthetic test account; no real cadet data.', dateOfJoining: now,
            profilePhotoUrl: null, passwordHash: hashes.get(spec.role)!, role: spec.role, status: 'ACTIVE',
            emailVerified: spec.emailVerified, mobileVerified: false, rank: spec.role === 'CADET' ? 'CDT' : 'TEST',
          }, select: { id: true },
        });
        created.set(spec.role, user);
      }
      await tx.seniorAssignment.create({ data: { seniorId: created.get('SENIOR')!.id, cadetId: created.get('CADET')!.id } });
      await tx.platoonSeniorAssignment.create({ data: { platoonSeniorId: created.get('PLATOON_SENIOR')!.id, platoonId: syntheticPlatoon.id } });
      await tx.drillInstructorAssignment.create({ data: { drillInstructorId: created.get('DRILL_INSTRUCTOR')!.id, platoonId: syntheticPlatoon.id } });
      return `created:${specs.map((spec) => spec.role).join(',')}`;
    }, { isolationLevel: 'Serializable' });
    return result;
  } catch (error) {
    if (createdCredentialOwner) {
      try { await fileStore.removeOwned(createdCredentialOwner); }
      catch { fail('CREDENTIAL_CLEANUP_FAILED'); }
    }
    if (error instanceof ProvisioningSafetyError) throw error;
    fail('PROVISIONING_TRANSACTION_FAILED');
  }
}

export async function readRuntimeIdentity(prisma: any): Promise<RuntimeDatabaseIdentity> {
  const rows = await prisma.$queryRaw`SELECT current_database() AS "databaseName", current_user AS "currentUser", current_schema() AS "currentSchema", inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort", current_setting('server_version_num')::int AS "versionNum", (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS "usingTls"`;
  if (!Array.isArray(rows) || rows.length !== 1) fail('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH');
  return rows[0] as RuntimeDatabaseIdentity;
}

export async function resolveExpectedStagingAddresses(): Promise<string[]> {
  try {
    const addresses = await lookup(EXPECTED_DATABASE_HOST, { all: true, verbatim: true });
    if (addresses.length === 0) fail('STAGING_DATABASE_DNS_IDENTITY_UNAVAILABLE');
    return addresses.map((entry) => entry.address);
  } catch { fail('STAGING_DATABASE_DNS_IDENTITY_UNAVAILABLE'); }
}

type PreflightCheck = { name: string; status: 'PASS' | 'FAIL'; detail: string };
export type ReadOnlyPreflightReport = { target: string; checks: PreflightCheck[]; ready: boolean };
type ReadOnlyPreflightOptions = {
  config: StagingProvisioningConfig;
  prisma: any;
  expectedAddresses?: string[];
  validateRootCertificate?: (config: StagingProvisioningConfig) => Promise<void>;
  checkCredentialDestination?: () => Promise<void>;
  now?: () => Date;
};

function addPreflightCheck(checks: PreflightCheck[], name: string, passed: boolean, passDetail: string, failDetail: string): void {
  checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail: passed ? passDetail : failDetail });
}

function safeErrorCode(error: unknown): string {
  return error instanceof ProvisioningSafetyError ? error.safeCode : 'CHECK_FAILED';
}

function buildCollisionCandidates(emails: Record<string, string>): AccountSpec[] {
  const fourRoles = buildAccountSpecs(emails);
  const gmailUsername = fourRoles[0].email.split('@')[0].split('+')[0];
  return [...fourRoles, {
    role: 'ADMIN_ANO', fullName: 'TEST Phase 4.4 ADMIN ANO',
    email: `${gmailUsername}+ncc-test-admin-ano@gmail.com`,
    regimentalNumber: 'TEST-P44-0005', collegeRollNumber: 'TEST-P44-ROLL-0005', emailVerified: false,
  }];
}

async function assertCredentialDestinationUnused(filePath = CREDENTIALS_PATH): Promise<void> {
  const directoryStat = await lstat(path.dirname(filePath)).catch(() => fail('PRIVATE_CREDENTIAL_DIRECTORY_REQUIRED'));
  if (!directoryStat.isDirectory() || (directoryStat.mode & 0o077) !== 0) fail('PRIVATE_CREDENTIAL_DIRECTORY_PERMISSIONS_REQUIRED');
  try {
    await lstat(filePath);
    fail('CREDENTIAL_FILE_ALREADY_EXISTS');
  } catch (error: any) {
    if (error instanceof ProvisioningSafetyError) throw error;
    if (error?.code !== 'ENOENT') fail('CREDENTIAL_FILE_CHECK_FAILED');
  }
}

function hasColumns(snapshot: SchemaSnapshot, table: string, fields: string[]): boolean {
  const present = new Set(snapshot.columns.map(({ tableName, columnName }) => `${tableName}.${columnName}`));
  return fields.every((field) => present.has(`${table}.${field}`));
}

/**
 * Executes database inspection only inside an explicit PostgreSQL READ ONLY transaction.
 * No provisioning dependency, OTP consumer, or credential writer is accepted by this API.
 */
export async function runReadOnlyPreflight(options: ReadOnlyPreflightOptions): Promise<ReadOnlyPreflightReport> {
  const { config, prisma } = options;
  const checks: PreflightCheck[] = [];
  let specs: AccountSpec[] = [];
  let prerequisitesPassed = true;

  // This invariant comes from the fixed role allowlist, independent of whether other config is valid.
  addPreflightCheck(checks, 'ADMIN_ANO exclusion', true,
    'ADMIN_ANO is hard-excluded from this shared-staging provisioning path.', '');

  try {
    assertStagingTarget(config);
    specs = buildAccountSpecs(config.emails);
    assertNoSharedStagingAdmin(specs);
    addPreflightCheck(checks, 'Private configuration and exact staging target', true, 'Loaded private config; target is the pinned staging host with strict TLS options.', '');
  } catch (error) {
    prerequisitesPassed = false;
    addPreflightCheck(checks, 'Private configuration and exact staging target', false, '', safeErrorCode(error));
  }

  if (prerequisitesPassed) {
    try {
      await (options.validateRootCertificate || validateRootCertificate)(config);
      addPreflightCheck(checks, 'TLS root certificate', true, 'Configured CA file is readable and outside the repository.', '');
    } catch (error) {
      prerequisitesPassed = false;
      addPreflightCheck(checks, 'TLS root certificate', false, '', safeErrorCode(error));
    }
  } else {
    addPreflightCheck(checks, 'TLS root certificate', false, '', 'Not checked because target validation failed.');
  }

  if (prerequisitesPassed) {
    try {
      await (options.checkCredentialDestination || (() => assertCredentialDestinationUnused()))();
      addPreflightCheck(checks, 'Private credential destination', true, 'Private directory is present and the target file is absent; no file was created.', '');
    } catch (error) {
      prerequisitesPassed = false;
      addPreflightCheck(checks, 'Private credential destination', false, '', safeErrorCode(error));
    }
  } else {
    addPreflightCheck(checks, 'Private credential destination', false, '', 'Not checked because a prerequisite failed.');
  }

  const redactedTarget = `${EXPECTED_DATABASE_HOST}:5432/postgres`;
  const dependentChecks = [
    'Read-only transaction enforcement', 'Database name and role', 'Server address and port',
    'PostgreSQL version', 'TLS status', 'Complete Prisma schema contract',
    'Role/status/OTP enums', 'Phase 2.1 migration state', 'Assignment-table structure',
    'Five synthetic identifier collisions', 'Reserved synthetic platoon scope', 'Current Cadet email proof',
  ];
  if (!prerequisitesPassed) {
    addPreflightCheck(checks, 'Pinned staging host DNS identity', false, '', 'Not checked because a local preflight prerequisite failed.');
    for (const name of dependentChecks) addPreflightCheck(checks, name, false, '', 'Not run because a local preflight prerequisite failed.');
    addPreflightCheck(checks, 'Four non-admin role eligibility', false, '', 'Not eligible; one or more local prerequisite checks failed.');
    return { target: redactedTarget, checks, ready: false };
  }

  let expectedAddresses: string[];
  try {
    expectedAddresses = options.expectedAddresses || await resolveExpectedStagingAddresses();
    if (!expectedAddresses.length) fail('STAGING_DATABASE_DNS_IDENTITY_UNAVAILABLE');
  } catch (error) {
    addPreflightCheck(checks, 'Pinned staging host DNS identity', false, '', safeErrorCode(error));
    for (const name of dependentChecks) addPreflightCheck(checks, name, false, '', 'Not run because pinned-host resolution failed.');
    addPreflightCheck(checks, 'Four non-admin role eligibility', false, '', 'Not eligible; pinned-host identity could not be verified.');
    return { target: redactedTarget, checks, ready: false };
  }
  addPreflightCheck(checks, 'Pinned staging host DNS identity', true, 'Pinned host resolved; resolved addresses will be matched to the connected server.', '');
  const preflightNow = (options.now || (() => new Date()))();

  try {
    await prisma.$transaction(async (tx: any) => {
      // This must be the first SQL statement in this transaction. It prevents accidental writes
      // even if a future edit adds a mutating query to this read-only path.
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      addPreflightCheck(checks, 'Read-only transaction enforcement', true, 'PostgreSQL transaction is explicitly READ ONLY.', '');

      try {
        const identity = await readRuntimeIdentity(tx);
        const addressMatches = Boolean(identity.serverAddress) && expectedAddresses.map(normalizeAddress).includes(normalizeAddress(identity.serverAddress!));
        const databaseAndRoleMatch = identity.databaseName === 'postgres' && identity.currentUser === 'postgres' && identity.currentSchema === 'public';
        const addressAndPortMatch = addressMatches && identity.serverPort === 5432;
        const versionMatches = Number.isInteger(identity.versionNum) && Math.floor(identity.versionNum / 10000) === 17;
        addPreflightCheck(checks, 'Database name and role', databaseAndRoleMatch, 'Connected database, role and schema match the pinned target.', 'Connected database, role or schema did not match the pinned target.');
        addPreflightCheck(checks, 'Server address and port', addressAndPortMatch, 'Connected server address matches pinned-host DNS and uses port 5432.', 'Connected server address or port did not match the pinned host.');
        addPreflightCheck(checks, 'PostgreSQL version', versionMatches, 'Connected server reports PostgreSQL 17.', 'Connected server is not PostgreSQL 17.');
        addPreflightCheck(checks, 'TLS status', identity.usingTls, 'The active PostgreSQL connection reports TLS enabled.', 'The active PostgreSQL connection does not report TLS.');
        if (!databaseAndRoleMatch || !addressAndPortMatch || !versionMatches || !identity.usingTls) {
          for (const name of dependentChecks.slice(5)) addPreflightCheck(checks, name, false, '', 'Not run because live database identity did not match.');
          return;
        }
      } catch (error) {
        for (const name of dependentChecks.slice(1, 5)) addPreflightCheck(checks, name, false, '', safeErrorCode(error));
        for (const name of dependentChecks.slice(5)) addPreflightCheck(checks, name, false, '', 'Not run because live identity did not match.');
        return;
      }

      let snapshot: SchemaSnapshot;
      try { snapshot = await readSchemaSnapshot(tx); }
      catch (error) {
        addPreflightCheck(checks, 'Complete Prisma schema contract', false, '', safeErrorCode(error));
        addPreflightCheck(checks, 'Role/status/OTP enums', false, '', 'Not checked because schema inspection failed.');
        addPreflightCheck(checks, 'Phase 2.1 migration state', false, '', 'Not checked because schema inspection failed.');
        addPreflightCheck(checks, 'Assignment-table structure', false, '', 'Not checked because schema inspection failed.');
        addPreflightCheck(checks, 'Five synthetic identifier collisions', false, '', 'Not checked because schema inspection failed.');
        addPreflightCheck(checks, 'Reserved synthetic platoon scope', false, '', 'Not checked because schema inspection failed.');
        addPreflightCheck(checks, 'Current Cadet email proof', false, '', 'Not checked because schema inspection failed.');
        return;
      }

      const userFields = ['id', 'email', 'regimentalNumber', 'collegeRollNumber', 'platoonName', 'fullName', 'role', 'status', 'emailVerified'];
      let canQueryUsers = hasColumns(snapshot, 'User', userFields);
      let contractError: unknown;
      try { assertRequiredColumns(snapshot); } catch (error) { contractError = error; }
      addPreflightCheck(checks, 'Complete Prisma schema contract', !contractError, 'All required User, OTP, Platoon and assignment columns are present.', safeErrorCode(contractError));
      try {
        assertRequiredEnums(snapshot);
        addPreflightCheck(checks, 'Role/status/OTP enums', true, 'Required role, ACTIVE status and registration-email purpose enum values are present.', '');
      } catch (error) { addPreflightCheck(checks, 'Role/status/OTP enums', false, '', safeErrorCode(error)); }
      if (!snapshot.migrationLedgerAvailable) {
        addPreflightCheck(checks, 'Phase 2.1 migration state', false, '', 'STAGING_MIGRATION_LEDGER_UNAVAILABLE');
      } else {
        try {
          const state = assertPhase21MigrationState(snapshot.phase21Migration);
          addPreflightCheck(checks, 'Phase 2.1 migration state', true, `Migration is ${state === 'missing' ? 'not applied' : 'rolled back'}.`, '');
        } catch (error) { addPreflightCheck(checks, 'Phase 2.1 migration state', false, '', safeErrorCode(error)); }
      }
      try {
        assertAssignmentSchema(snapshot);
        addPreflightCheck(checks, 'Assignment-table structure', true, 'Senior, Platoon Senior and Drill Instructor assignment columns are present.', '');
      } catch (error) { addPreflightCheck(checks, 'Assignment-table structure', false, '', safeErrorCode(error)); }

      if (!canQueryUsers) {
        addPreflightCheck(checks, 'Five synthetic identifier collisions', false, '', 'Not checked because required User identifier columns are missing.');
        addPreflightCheck(checks, 'Reserved synthetic platoon scope', false, '', 'Not checked because required User scope columns are missing.');
      } else {
        try {
          const candidates = buildCollisionCandidates(config.emails);
          const matchingUsers = await tx.user.findMany({
            where: { OR: [
              { email: { in: candidates.map((spec) => spec.email), mode: 'insensitive' } },
              { regimentalNumber: { in: candidates.map((spec) => spec.regimentalNumber) } },
              { collegeRollNumber: { in: candidates.map((spec) => spec.collegeRollNumber) } },
            ] }, select: { id: true },
          });
          addPreflightCheck(checks, 'Five synthetic identifier collisions', matchingUsers.length === 0,
            'No synthetic email, regimental number or college-roll identifier matches an existing user.',
            `${matchingUsers.length} existing user record(s) match reserved identifiers; values are withheld.`);
        } catch (error) { addPreflightCheck(checks, 'Five synthetic identifier collisions', false, '', safeErrorCode(error)); }

        try {
          const reservedUsers = await tx.user.findMany({
            where: { platoonName: SYNTHETIC_PLATOON_NAME },
            select: { id: true, email: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, role: true, status: true, emailVerified: true },
          });
          detectReservedPlatoonCollision(reservedUsers, specs);
          addPreflightCheck(checks, 'Reserved synthetic platoon scope', true, 'No non-synthetic user occupies the reserved platoon name.', '');
        } catch (error) {
          addPreflightCheck(checks, 'Reserved synthetic platoon scope', false, '', error instanceof ProvisioningSafetyError ? error.safeCode : 'CHECK_FAILED');
        }
      }

      if (!hasColumns(snapshot, 'OtpChallenge', ['purpose', 'destination', 'userId', 'otpHash', 'verifiedAt', 'proofExpiresAt', 'consumedAt', 'createdAt'])) {
        addPreflightCheck(checks, 'Current Cadet email proof', false, '', 'Not checked because required OTP proof columns are missing.');
      } else {
        try {
          const cadet = specs.find((spec) => spec.role === 'CADET')!;
          const proof = await tx.otpChallenge.findFirst({
            where: { purpose: 'REGISTRATION_EMAIL', destination: cadet.email, userId: null, otpHash: null,
              verifiedAt: { not: null, lte: preflightNow }, proofExpiresAt: { gt: preflightNow }, consumedAt: null },
            orderBy: { createdAt: 'desc' }, select: { id: true },
          });
          addPreflightCheck(checks, 'Current Cadet email proof', Boolean(proof), 'A current proof exists; preflight did not consume it.', 'No current verified proof exists for the configured Cadet address.');
        } catch (error) { addPreflightCheck(checks, 'Current Cadet email proof', false, '', safeErrorCode(error)); }
      }
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if (!checks.some((check) => check.name === 'Read-only transaction enforcement')) {
      addPreflightCheck(checks, 'Read-only transaction enforcement', false, '', safeErrorCode(error));
    }
    const remaining = dependentChecks.filter((name) => !checks.some((check) => check.name === name));
    for (const name of remaining) addPreflightCheck(checks, name, false, '', 'Not run because read-only inspection failed.');
  }

  const ready = checks.every((check) => check.status === 'PASS');
  addPreflightCheck(checks, 'Four non-admin role eligibility', ready,
    'CADET, SENIOR, PLATOON_SENIOR and DRILL_INSTRUCTOR are eligible as a group.',
    'Not eligible; review the failed checks above.');
  return { target: redactedTarget, checks, ready };
}

export async function readSchemaSnapshot(prisma: any): Promise<SchemaSnapshot> {
  const columns = await prisma.$queryRaw`SELECT table_name AS "tableName", column_name AS "columnName" FROM information_schema.columns WHERE table_schema = 'public'`;
  const uniqueIndexes = await prisma.$queryRaw`SELECT tablename AS "tableName", indexdef AS "indexDefinition" FROM pg_indexes WHERE schemaname = 'public'`;
  const foreignKeys = await prisma.$queryRaw`SELECT relation.relname AS "tableName", pg_get_constraintdef(constraint_row.oid) AS "constraintDefinition" FROM pg_constraint constraint_row JOIN pg_class relation ON relation.oid = constraint_row.conrelid JOIN pg_namespace schema_row ON schema_row.oid = relation.relnamespace WHERE schema_row.nspname = 'public' AND constraint_row.contype = 'f'`;
  const enumValues = await prisma.$queryRaw`SELECT t.typname AS "enumName", e.enumlabel AS "value" FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public'`;
  let phase21Migration: SchemaSnapshot['phase21Migration'];
  try {
    phase21Migration = await prisma.$queryRaw`SELECT migration_name, finished_at, rolled_back_at FROM public."_prisma_migrations" WHERE migration_name = ${PHASE_21_MIGRATION}`;
  } catch { return { columns, uniqueIndexes, foreignKeys, enumValues, phase21Migration: [], migrationLedgerAvailable: false }; }
  return { columns, uniqueIndexes, foreignKeys, enumValues, phase21Migration, migrationLedgerAvailable: true };
}

const PREFLIGHT_CHECK_NAMES = [
  'Private configuration and exact staging target', 'ADMIN_ANO exclusion', 'TLS root certificate',
  'Private credential destination', 'Pinned staging host DNS identity', 'Read-only transaction enforcement',
  'Database name and role', 'Server address and port', 'PostgreSQL version', 'TLS status',
  'Complete Prisma schema contract', 'Role/status/OTP enums',
  'Phase 2.1 migration state', 'Assignment-table structure', 'Five synthetic identifier collisions',
  'Reserved synthetic platoon scope', 'Current Cadet email proof', 'Four non-admin role eligibility',
];

function preflightBlockedReport(name: string, code: string): ReadOnlyPreflightReport {
  const checks = PREFLIGHT_CHECK_NAMES.map((checkName): PreflightCheck => {
    if (checkName === 'ADMIN_ANO exclusion') {
      return { name: checkName, status: 'PASS', detail: 'ADMIN_ANO is hard-excluded from this shared-staging provisioning path.' };
    }
    if (checkName === 'Four non-admin role eligibility') {
      return { name: checkName, status: 'FAIL', detail: 'Not eligible; one or more required checks did not pass.' };
    }
    return {
      name: checkName,
      status: 'FAIL',
      detail: checkName === name ? code : 'Not run because a prerequisite failed.',
    };
  });
  return { target: `${EXPECTED_DATABASE_HOST}:5432/postgres`, checks, ready: false };
}

function printReadOnlyPreflightReport(report: ReadOnlyPreflightReport): void {
  console.log(`[PREFLIGHT] Expected pinned target (actual endpoint is not echoed): ${report.target}`);
  for (const check of report.checks) console.log(`[${check.status}] ${check.name}: ${check.detail}`);
  console.log(report.ready ? 'READY FOR FOUR-ROLE PROVISIONING' : 'NOT READY');
}

async function runPreflightCli(): Promise<void> {
  let config: StagingProvisioningConfig;
  try { config = await loadPrivateConfig(); }
  catch (error) {
    printReadOnlyPreflightReport(preflightBlockedReport('Private configuration and exact staging target', safeErrorCode(error)));
    process.exitCode = 1;
    return;
  }
  try { assertNoEnvironmentProvisioningOverrides(process.env); }
  catch (error) {
    printReadOnlyPreflightReport(preflightBlockedReport('Private configuration and exact staging target', safeErrorCode(error)));
    process.exitCode = 1;
    return;
  }
  try { assertStagingTarget(config); }
  catch (error) {
    printReadOnlyPreflightReport(preflightBlockedReport('Private configuration and exact staging target', safeErrorCode(error)));
    process.exitCode = 1;
    return;
  }
  try { await validateRootCertificate(config); }
  catch (error) {
    printReadOnlyPreflightReport(preflightBlockedReport('TLS root certificate', safeErrorCode(error)));
    process.exitCode = 1;
    return;
  }

  let prisma: PrismaClient | undefined;
  let report: ReadOnlyPreflightReport;
  try {
    prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
    report = await runReadOnlyPreflight({ config, prisma });
  } catch (error) {
    report = preflightBlockedReport('Read-only transaction enforcement', safeErrorCode(error));
  } finally {
    if (prisma) {
      try { await prisma.$disconnect(); }
      catch { report = preflightBlockedReport('Read-only transaction enforcement', 'DATABASE_DISCONNECT_FAILED'); }
    }
  }
  printReadOnlyPreflightReport(report!);
  if (!report!.ready) process.exitCode = 1;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.length === 1 && args[0] === '--preflight-only') {
    await runPreflightCli();
    return; // hard boundary: preflight cannot fall through into provisioning
  }
  if (args.length !== 0) fail('CLI_ARGUMENTS_INVALID');

  const config = await loadPrivateConfig(); // the sole configuration source; process.env is intentionally ignored
  assertNoEnvironmentProvisioningOverrides(process.env);
  assertStagingTarget(config);
  await validateRootCertificate(config);
  const specs = buildAccountSpecs(config.emails);
  assertNoSharedStagingAdmin(specs);
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    const expectedAddresses = await resolveExpectedStagingAddresses();
    assertRuntimeDatabaseIdentity(await readRuntimeIdentity(prisma), expectedAddresses);
    const schemaSnapshot = await readSchemaSnapshot(prisma);
    assertSchemaSnapshot(schemaSnapshot);
    const result = await provisionSyntheticStagingAccounts({ prisma, config, schemaSnapshot, credentialsPath: CREDENTIALS_PATH });
    console.log(`[${result.startsWith('created:') ? 'CREATED' : 'UNCHANGED'}] ${result.replace('created:', '')}`);
    if (result === 'already-present-credentials-unavailable') console.log('Existing synthetic accounts are complete, but the private credentials file is unavailable; no accounts or credentials were changed.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const code = error instanceof ProvisioningSafetyError ? error.safeCode : 'PROVISIONING_FAILED';
    console.error(`[BLOCKED] ${code}`);
    process.exitCode = 1;
  });
}
