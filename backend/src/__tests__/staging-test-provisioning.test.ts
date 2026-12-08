import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  AccountSpec,
  assertNoEnvironmentProvisioningOverrides,
  assertNoSharedStagingAdmin,
  assertPhase21MigrationState,
  assertRuntimeDatabaseIdentity,
  assertSchemaSnapshot,
  assertStagingTarget,
  buildAccountSpecs,
  CredentialFileOwner,
  CredentialFileStore,
  CREDENTIALS_PATH,
  CONFIG_PATH,
  EXPECTED_PROJECT_REF,
  formatCredentials,
  parsePrivateConfig,
  PHASE_21_MIGRATION,
  ProvisioningSafetyError,
  provisionSyntheticStagingAccounts,
  runReadOnlyPreflight,
  SchemaSnapshot,
  StagingProvisioningConfig,
  SYNTHETIC_PLATOON_NAME,
  validateRootCertificate,
} from '../scripts/provisionStagingTestAccounts';

const emails = {
  CADET: 'testphase44ncc+ncc-test-cadet@gmail.com',
  SENIOR: 'authorized.senior.test@gmail.com',
  PLATOON_SENIOR: 'testphase44ncc+ncc-test-platoon-senior@gmail.com',
  DRILL_INSTRUCTOR: 'testphase44ncc+ncc-test-drill-instructor@gmail.com',
};
const rootCert = '/private/supabase-root-ca.pem';
const databaseUrl = `postgresql://postgres:unit-test-only@db.${EXPECTED_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require&sslaccept=strict&sslrootcert=${encodeURIComponent(rootCert)}`;
const config: StagingProvisioningConfig = {
  enabled: 'true', expectedProjectRef: EXPECTED_PROJECT_REF, databaseUrl,
  sslRootCertPath: rootCert, roles: 'CADET,SENIOR,PLATOON_SENIOR,DRILL_INSTRUCTOR', emails,
};
const fakeCredentialPath = '/private/unit-test-only/credentials.txt';
const now = new Date('2026-12-08T00:00:00.000Z');

function baselineSnapshot(): SchemaSnapshot {
  const fields: Record<string, string[]> = {
    User: ['id', 'fullName', 'regimentalNumber', 'collegeRollNumber', 'email', 'phone', 'year', 'branch', 'platoonName', 'battalion', 'company', 'group', 'team', 'enrollmentDetails', 'dateOfJoining', 'profilePhotoUrl', 'passwordHash', 'role', 'status', 'emailVerified', 'mobileVerified', 'rank', 'digitalIdToken', 'createdAt', 'updatedAt'],
    Platoon: ['id', 'name', 'description', 'createdAt'],
    SeniorAssignment: ['id', 'seniorId', 'cadetId', 'assignedAt'],
    PlatoonSeniorAssignment: ['id', 'platoonSeniorId', 'platoonId', 'assignedAt'],
    DrillInstructorAssignment: ['id', 'drillInstructorId', 'platoonId', 'assignedAt'],
    OtpChallenge: ['id', 'purpose', 'userId', 'destination', 'otpHash', 'expiresAt', 'verifiedAt', 'proofExpiresAt', 'consumedAt', 'attemptCount', 'sendCount', 'rememberMe', 'lastSentAt', 'createdAt'],
  };
  return {
    columns: Object.entries(fields).flatMap(([tableName, names]) => names.map((columnName) => ({ tableName, columnName }))),
    uniqueIndexes: [
      ['User', 'email'], ['User', 'regimentalNumber'], ['User', 'collegeRollNumber'], ['Platoon', 'name'],
      ['SeniorAssignment', 'cadetId'], ['PlatoonSeniorAssignment', 'platoonSeniorId, platoonId'],
      ['DrillInstructorAssignment', 'drillInstructorId, platoonId'],
    ].map(([tableName, columns]) => ({ tableName, indexDefinition: `CREATE UNIQUE INDEX ON public."${tableName}" USING btree (${columns.split(', ').map((column) => `"${column}"`).join(', ')})` })),
    foreignKeys: [
      ['SeniorAssignment', 'seniorId', 'User'], ['SeniorAssignment', 'cadetId', 'User'],
      ['PlatoonSeniorAssignment', 'platoonSeniorId', 'User'], ['PlatoonSeniorAssignment', 'platoonId', 'Platoon'],
      ['DrillInstructorAssignment', 'drillInstructorId', 'User'], ['DrillInstructorAssignment', 'platoonId', 'Platoon'],
    ].map(([tableName, source, target]) => ({ tableName, constraintDefinition: `FOREIGN KEY ("${source}") REFERENCES "${target}"(id) ON DELETE CASCADE` })),
    enumValues: [
      ...['CADET', 'SENIOR', 'PLATOON_SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].map((value) => ({ enumName: 'Role', value })),
      { enumName: 'AccountStatus', value: 'ACTIVE' }, { enumName: 'OtpPurpose', value: 'REGISTRATION_EMAIL' },
    ],
    phase21Migration: [], migrationLedgerAvailable: true,
  };
}

function isSafetyCode(code: string, action: () => unknown) {
  assert.throws(action, (error: unknown) => error instanceof ProvisioningSafetyError && error.safeCode === code);
}

async function rejectsSafetyCode(code: string, action: () => Promise<unknown>) {
  await assert.rejects(action, (error: unknown) => error instanceof ProvisioningSafetyError && error.safeCode === code);
}

function makeCredentialStore(options: { exists?: boolean; writeError?: boolean; removeError?: boolean } = {}) {
  let exists = options.exists || false;
  const state = { writes: 0, removals: 0, contents: '', owner: undefined as CredentialFileOwner | undefined };
  const store: CredentialFileStore = {
    exists: async () => exists,
    createAtomic: async (filePath, contents) => {
      state.writes += 1;
      if (options.writeError) throw new ProvisioningSafetyError('CREDENTIAL_FILE_WRITE_FAILED');
      exists = true;
      state.contents = contents;
      state.owner = { path: filePath, device: 1, inode: state.writes };
      return state.owner;
    },
    removeOwned: async (owner) => {
      state.removals += 1;
      assert.equal(owner, state.owner);
      if (options.removeError) throw new Error('simulated filesystem cleanup failure');
      exists = false;
      state.contents = '';
    },
  };
  return { store, state, get exists() { return exists; } };
}

function makeTransaction(overrides: Record<string, any> = {}) {
  const specs = buildAccountSpecs(emails);
  const created: any[] = [];
  const links: Record<string, any[]> = { senior: [], platoonSenior: [], drillInstructor: [] };
  let findManyCall = 0;
  let proofUpdateWhere: any;
  let proofFindWhere: any;
  let proofConsumed = 0;
  let platoon: any = null;
  const tx: any = {
    user: {
      findMany: async () => {
        findManyCall += 1;
        return findManyCall === 1 ? (overrides.existingUsers || []) : (overrides.reservedPlatoonUsers || []);
      },
      create: async ({ data }: any) => { const row = { id: `synthetic-user-${created.length + 1}`, data }; created.push(row); return { id: row.id }; },
    },
    platoon: {
      findUnique: async () => overrides.existingPlatoon || null,
      create: async ({ data }: any) => { platoon = { id: 'synthetic-platoon-id', ...data }; return { id: platoon.id, name: platoon.name }; },
    },
    otpChallenge: {
      findFirst: async ({ where }: any) => { proofFindWhere = where; return overrides.proof === undefined ? { id: 'proof-id' } : overrides.proof; },
      updateMany: async ({ where }: any) => { proofUpdateWhere = where; proofConsumed += 1; return { count: overrides.proofUpdateCount === undefined ? 1 : overrides.proofUpdateCount }; },
    },
    seniorAssignment: { create: async ({ data }: any) => { links.senior.push(data); } },
    platoonSeniorAssignment: { create: async ({ data }: any) => { links.platoonSenior.push(data); } },
    drillInstructorAssignment: { create: async ({ data }: any) => { links.drillInstructor.push(data); } },
  };
  return {
    specs, created, links, tx, get platoon() { return platoon; }, get proofConsumed() { return proofConsumed; },
    get proofFindWhere() { return proofFindWhere; }, get proofUpdateWhere() { return proofUpdateWhere; },
    rollback() {
      created.length = 0;
      links.senior.length = 0;
      links.platoonSenior.length = 0;
      links.drillInstructor.length = 0;
      platoon = null;
      proofConsumed = 0;
    },
  };
}

function makeReadOnlyPreflightPrisma(overrides: Record<string, any> = {}) {
  const calls: {
    transactions: number; transactionCommands: string[]; rawQueries: number; userReads: number;
    otpReads: number; writes: number; otpWhere?: any; identifierWhere?: any;
  } = { transactions: 0, transactionCommands: [], rawQueries: 0, userReads: 0, otpReads: 0, writes: 0 };
  const identity = {
    databaseName: 'postgres', currentUser: 'postgres', currentSchema: 'public',
    serverAddress: '203.0.113.10', serverPort: 5432, versionNum: 170012, usingTls: true,
    ...(overrides.identity || {}),
  };
  const snapshot = overrides.snapshot || baselineSnapshot();
  const tx: any = {
    $executeRaw: async (strings: TemplateStringsArray) => {
      const command = strings.join('').trim();
      calls.transactionCommands.push(command);
      if (overrides.readOnlyError) throw overrides.readOnlyError;
      return 0;
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      calls.rawQueries += 1;
      const query = strings.join(' ');
      if (query.includes('current_database()')) {
        if (overrides.identityError) throw overrides.identityError;
        return [identity];
      }
      if (query.includes('information_schema.columns')) return snapshot.columns;
      if (query.includes('FROM pg_indexes')) return snapshot.uniqueIndexes;
      if (query.includes('FROM pg_constraint')) return snapshot.foreignKeys;
      if (query.includes('FROM pg_type')) return snapshot.enumValues;
      if (query.includes('_prisma_migrations')) {
        if (!snapshot.migrationLedgerAvailable) throw new Error('ledger unavailable');
        return snapshot.phase21Migration;
      }
      throw new Error('unexpected read-only query');
    },
    user: {
      findMany: async ({ where }: any) => {
        calls.userReads += 1;
        if (where.OR) { calls.identifierWhere = where; return overrides.identifierCollisions || []; }
        if (where.platoonName) return overrides.reservedPlatoonUsers || [];
        throw new Error('unexpected user query');
      },
      create: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      update: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      updateMany: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      delete: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      deleteMany: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      upsert: async () => { calls.writes += 1; throw new Error('write forbidden'); },
    },
    otpChallenge: {
      findFirst: async ({ where }: any) => {
        calls.otpReads += 1;
        calls.otpWhere = where;
        return overrides.proof === undefined ? { id: 'proof-id' } : overrides.proof;
      },
      create: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      update: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      updateMany: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      delete: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      deleteMany: async () => { calls.writes += 1; throw new Error('write forbidden'); },
      upsert: async () => { calls.writes += 1; throw new Error('write forbidden'); },
    },
  };
  const prisma = {
    $transaction: async (callback: (tx: any) => Promise<unknown>, options: any) => {
      calls.transactions += 1;
      assert.equal(options.isolationLevel, 'Serializable');
      return callback(tx);
    },
  };
  return { prisma, calls };
}

async function run() {
  assert.equal(existsSync(CONFIG_PATH), false, 'test does not create a private local configuration file');
  assert.equal(existsSync(CREDENTIALS_PATH), false, 'test does not begin with a credential file');
  // Private config is parsed directly; absent or duplicate values cannot be supplied by process.env.
  const configText = [
    'NCC_STAGING_PROVISIONING_ENABLED=true', `NCC_STAGING_EXPECTED_PROJECT_REF=${EXPECTED_PROJECT_REF}`,
    `NCC_STAGING_DATABASE_URL="${databaseUrl}"`, `NCC_STAGING_SSL_ROOT_CERT=${rootCert}`,
    'NCC_STAGING_TEST_ROLES=CADET,SENIOR,PLATOON_SENIOR,DRILL_INSTRUCTOR',
    ...Object.entries(emails).map(([role, email]) => `NCC_STAGING_TEST_EMAIL_${role}=${email}`),
  ].join('\n');
  assert.equal(parsePrivateConfig(configText).databaseUrl, databaseUrl);
  isSafetyCode('LOCAL_CONFIG_VALUE_REQUIRED', () => parsePrivateConfig(''));
  isSafetyCode('LOCAL_CONFIG_DUPLICATE_KEY', () => parsePrivateConfig(`${configText}\nNCC_STAGING_PROVISIONING_ENABLED=false`));
  isSafetyCode('LOCAL_CONFIG_CONTAINS_UNEXPECTED_KEY', () => parsePrivateConfig(`${configText}\nDATABASE_URL=not-allowed`));
  assert.doesNotThrow(() => assertNoEnvironmentProvisioningOverrides({}));
  isSafetyCode('INHERITED_PROVISIONING_CONFIGURATION_REJECTED', () => assertNoEnvironmentProvisioningOverrides({ DATABASE_URL: 'not-read' }));
  isSafetyCode('INHERITED_PROVISIONING_CONFIGURATION_REJECTED', () => assertNoEnvironmentProvisioningOverrides({ NCC_STAGING_DATABASE_URL: 'not-read' }));

  assert.doesNotThrow(() => assertStagingTarget(config));
  isSafetyCode('EXPLICIT_STAGING_FLAG_REQUIRED', () => assertStagingTarget({ ...config, enabled: 'false' }));
  isSafetyCode('EXPECTED_STAGING_PROJECT_MISMATCH', () => assertStagingTarget({ ...config, expectedProjectRef: 'wrong' }));
  isSafetyCode('DATABASE_PROJECT_IDENTITY_UNVERIFIED_OR_NOT_STAGING', () => assertStagingTarget({ ...config, databaseUrl: databaseUrl.replace(`db.${EXPECTED_PROJECT_REF}.supabase.co`, 'db.otherproject.supabase.co') }));
  isSafetyCode('STAGING_DATABASE_URL_PARAMETER_NOT_ALLOWED', () => assertStagingTarget({ ...config, databaseUrl: `${databaseUrl}&sslcert=/tmp/other.pem` }));
  isSafetyCode('STAGING_SSL_PARAMETER_DUPLICATE', () => assertStagingTarget({ ...config, databaseUrl: `${databaseUrl}&sslmode=disable` }));
  isSafetyCode('STAGING_TLS_CERTIFICATE_AND_HOST_VALIDATION_REQUIRED', () => assertStagingTarget({ ...config, databaseUrl: databaseUrl.replace('sslaccept=strict', 'sslaccept=accept_invalid_certs') }));
  isSafetyCode('STAGING_TLS_CERTIFICATE_AND_HOST_VALIDATION_REQUIRED', () => assertStagingTarget({ ...config, databaseUrl: databaseUrl.replace('sslmode=require', 'sslmode=prefer') }));
  await rejectsSafetyCode('STAGING_TLS_ROOT_CERT_UNREADABLE', () => validateRootCertificate({ ...config, sslRootCertPath: '/definitely-not-present/ncc-test-root-ca.pem' }));
  isSafetyCode('ADMIN_ANO_REQUIRES_DEDICATED_SANITIZED_DATABASE', () => assertNoSharedStagingAdmin([{ role: 'ADMIN_ANO' } as AccountSpec]));
  isSafetyCode('EXPLICIT_NON_ADMIN_ROLE_SET_REQUIRED', () => buildAccountSpecs(emails, ['CADET', 'ADMIN_ANO'] as any));

  assert.doesNotThrow(() => assertSchemaSnapshot(baselineSnapshot()));
  const missingAssignmentIndex = baselineSnapshot();
  missingAssignmentIndex.uniqueIndexes = missingAssignmentIndex.uniqueIndexes.filter((index) => index.tableName !== 'DrillInstructorAssignment');
  isSafetyCode('STAGING_ASSIGNMENT_SCHEMA_INVALID', () => assertSchemaSnapshot(missingAssignmentIndex));
  const missingAssignmentForeignKey = baselineSnapshot();
  missingAssignmentForeignKey.foreignKeys = missingAssignmentForeignKey.foreignKeys.filter((foreignKey) => !(foreignKey.tableName === 'PlatoonSeniorAssignment' && foreignKey.constraintDefinition.includes('platoonId')));
  isSafetyCode('STAGING_ASSIGNMENT_SCHEMA_INVALID', () => assertSchemaSnapshot(missingAssignmentForeignKey));
  const missingOtpField = baselineSnapshot();
  missingOtpField.columns = missingOtpField.columns.filter((column) => !(column.tableName === 'OtpChallenge' && column.columnName === 'userId'));
  isSafetyCode('STAGING_SCHEMA_MISSING_REQUIRED_BASELINE_COLUMN', () => assertSchemaSnapshot(missingOtpField));
  const missingRole = baselineSnapshot();
  missingRole.enumValues = missingRole.enumValues.filter((entry) => entry.enumName !== 'Role' || entry.value !== 'DRILL_INSTRUCTOR');
  isSafetyCode('STAGING_SCHEMA_MISSING_REQUIRED_ENUM_VALUE', () => assertSchemaSnapshot(missingRole));
  isSafetyCode('STAGING_MIGRATION_LEDGER_UNAVAILABLE', () => assertSchemaSnapshot({ ...baselineSnapshot(), migrationLedgerAvailable: false }));

  assert.equal(assertPhase21MigrationState([]), 'missing');
  assert.equal(assertPhase21MigrationState([{ migration_name: PHASE_21_MIGRATION, finished_at: null, rolled_back_at: now }]), 'rolled-back');
  isSafetyCode('PHASE_21_MIGRATION_ALREADY_APPLIED', () => assertPhase21MigrationState([{ migration_name: PHASE_21_MIGRATION, finished_at: now, rolled_back_at: null }]));
  isSafetyCode('PHASE_21_MIGRATION_INCOMPLETE', () => assertPhase21MigrationState([{ migration_name: PHASE_21_MIGRATION, finished_at: null, rolled_back_at: null }]));
  isSafetyCode('PHASE_21_MIGRATION_STATE_AMBIGUOUS', () => assertPhase21MigrationState([{ migration_name: PHASE_21_MIGRATION, finished_at: now, rolled_back_at: now }]));
  isSafetyCode('PHASE_21_MIGRATION_STATE_AMBIGUOUS', () => assertPhase21MigrationState([
    { migration_name: PHASE_21_MIGRATION, finished_at: null, rolled_back_at: now },
    { migration_name: PHASE_21_MIGRATION, finished_at: null, rolled_back_at: now },
  ]));

  const identity = { databaseName: 'postgres', currentUser: 'postgres', currentSchema: 'public', serverAddress: '10.0.0.8', serverPort: 5432, versionNum: 170012, usingTls: true };
  assert.doesNotThrow(() => assertRuntimeDatabaseIdentity(identity, ['10.0.0.8']));
  isSafetyCode('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH', () => assertRuntimeDatabaseIdentity({ ...identity, usingTls: false }, ['10.0.0.8']));
  isSafetyCode('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH', () => assertRuntimeDatabaseIdentity(identity, ['10.0.0.9']));
  isSafetyCode('STAGING_DATABASE_RUNTIME_IDENTITY_MISMATCH', () => assertRuntimeDatabaseIdentity({ ...identity, databaseName: 'other' }, ['10.0.0.8']));
  isSafetyCode('STAGING_POSTGRESQL_17_REQUIRED', () => assertRuntimeDatabaseIdentity({ ...identity, versionNum: 160010 }, ['10.0.0.8']));

  // The dedicated CLI preflight is strictly read-only; all database behavior below is mocked.
  const preflight = makeReadOnlyPreflightPrisma();
  let credentialDestinationChecks = 0;
  const preflightReport = await runReadOnlyPreflight({
    config, prisma: preflight.prisma, expectedAddresses: ['203.0.113.10'], now: () => now,
    validateRootCertificate: async () => undefined,
    checkCredentialDestination: async () => { credentialDestinationChecks += 1; },
  });
  assert.equal(preflightReport.ready, true);
  assert.equal(preflightReport.checks.every((check) => check.status === 'PASS'), true);
  assert.equal(preflightReport.checks.find((check) => check.name === 'ADMIN_ANO exclusion')?.status, 'PASS');
  assert.match(preflightReport.checks.find((check) => check.name === 'Four non-admin role eligibility')?.detail || '', /CADET, SENIOR, PLATOON_SENIOR and DRILL_INSTRUCTOR/);
  assert.equal(preflightReport.checks.find((check) => check.name === 'Current Cadet email proof')?.status, 'PASS');
  assert.equal(preflightReport.target.includes('://'), false, 'report target is redacted');
  assert.deepEqual(preflight.calls.transactionCommands, ['SET TRANSACTION READ ONLY']);
  assert.equal(preflight.calls.transactions, 1);
  assert.equal(preflight.calls.writes, 0);
  assert.equal(preflight.calls.otpReads, 1);
  assert.equal(preflight.calls.otpWhere.destination, emails.CADET);
  assert.equal(preflight.calls.otpWhere.consumedAt, null);
  assert.equal(preflight.calls.identifierWhere.OR[0].email.in.length, 5, 'collision scan covers four non-admin identities and reserved admin identity');
  assert.equal(preflight.calls.identifierWhere.OR[1].regimentalNumber.in.length, 5);
  assert.equal(preflight.calls.identifierWhere.OR[2].collegeRollNumber.in.length, 5);
  assert.equal(credentialDestinationChecks, 1);
  assert.equal(existsSync(CONFIG_PATH), false);
  assert.equal(existsSync(CREDENTIALS_PATH), false, 'read-only preflight did not create a credential file');

  const wrongTarget = makeReadOnlyPreflightPrisma();
  const wrongTargetReport = await runReadOnlyPreflight({
    config: { ...config, databaseUrl: databaseUrl.replace(`db.${EXPECTED_PROJECT_REF}.supabase.co`, 'db.otherproject.supabase.co') },
    prisma: wrongTarget.prisma, validateRootCertificate: async () => undefined,
    checkCredentialDestination: async () => undefined,
  });
  assert.equal(wrongTargetReport.ready, false);
  assert.equal(wrongTarget.calls.transactions, 0, 'unexpected database target is rejected before connection');

  const inheritedTargetReport = await runReadOnlyPreflight({
    config: { ...config, enabled: 'false' }, prisma: makeReadOnlyPreflightPrisma().prisma,
  });
  assert.equal(inheritedTargetReport.ready, false);

  const missingCaDb = makeReadOnlyPreflightPrisma();
  const missingCaReport = await runReadOnlyPreflight({
    config, prisma: missingCaDb.prisma,
    validateRootCertificate: async () => { throw new ProvisioningSafetyError('STAGING_TLS_ROOT_CERT_UNREADABLE'); },
    checkCredentialDestination: async () => undefined,
  });
  assert.equal(missingCaReport.ready, false);
  assert.equal(missingCaDb.calls.transactions, 0, 'missing CA is rejected before connection');

  const readOnlyEnforcementFailure = makeReadOnlyPreflightPrisma({ readOnlyError: new Error('read-only transaction rejected') });
  const readOnlyEnforcementReport = await runReadOnlyPreflight({
    config, prisma: readOnlyEnforcementFailure.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(readOnlyEnforcementReport.ready, false);
  assert.equal(readOnlyEnforcementReport.checks.find((check) => check.name === 'Read-only transaction enforcement')?.status, 'FAIL');
  assert.equal(readOnlyEnforcementFailure.calls.rawQueries, 0);
  assert.equal(readOnlyEnforcementFailure.calls.writes, 0);

  const tlsFailure = makeReadOnlyPreflightPrisma({ identity: { usingTls: false } });
  const tlsFailureReport = await runReadOnlyPreflight({
    config, prisma: tlsFailure.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(tlsFailureReport.ready, false);
  assert.equal(tlsFailureReport.checks.find((check) => check.name === 'TLS status')?.status, 'FAIL');
  assert.equal(tlsFailure.calls.writes, 0);
  assert.equal(tlsFailure.calls.userReads, 0);
  assert.equal(tlsFailure.calls.otpReads, 0);

  const appliedMigrationSnapshot = baselineSnapshot();
  appliedMigrationSnapshot.phase21Migration = [{ migration_name: PHASE_21_MIGRATION, finished_at: now, rolled_back_at: null }];
  const migrationFailure = makeReadOnlyPreflightPrisma({ snapshot: appliedMigrationSnapshot });
  const migrationFailureReport = await runReadOnlyPreflight({
    config, prisma: migrationFailure.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(migrationFailureReport.ready, false);
  assert.equal(migrationFailureReport.checks.find((check) => check.name === 'Phase 2.1 migration state')?.status, 'FAIL');
  assert.equal(migrationFailure.calls.writes, 0);

  const incompleteSchema = baselineSnapshot();
  incompleteSchema.columns = incompleteSchema.columns.filter((column) => !(column.tableName === 'OtpChallenge' && column.columnName === 'consumedAt'));
  const schemaFailure = makeReadOnlyPreflightPrisma({ snapshot: incompleteSchema });
  const schemaFailureReport = await runReadOnlyPreflight({
    config, prisma: schemaFailure.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(schemaFailureReport.ready, false);
  assert.equal(schemaFailureReport.checks.find((check) => check.name === 'Complete Prisma schema contract')?.status, 'FAIL');
  assert.equal(schemaFailure.calls.writes, 0);

  const platoonCollision = makeReadOnlyPreflightPrisma({ reservedPlatoonUsers: [{ id: 'existing-user', email: 'unrelated@local.test' }] });
  const platoonCollisionReport = await runReadOnlyPreflight({
    config, prisma: platoonCollision.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(platoonCollisionReport.ready, false);
  assert.equal(platoonCollisionReport.checks.find((check) => check.name === 'Reserved synthetic platoon scope')?.status, 'FAIL');
  assert.equal(platoonCollision.calls.writes, 0);

  const identifierCollision = makeReadOnlyPreflightPrisma({ identifierCollisions: [{ id: 'existing-id' }] });
  const identifierCollisionReport = await runReadOnlyPreflight({
    config, prisma: identifierCollision.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(identifierCollisionReport.ready, false);
  assert.equal(identifierCollisionReport.checks.find((check) => check.name === 'Five synthetic identifier collisions')?.status, 'FAIL');

  const adminConfig = { ...config, roles: 'CADET,SENIOR,PLATOON_SENIOR,DRILL_INSTRUCTOR,ADMIN_ANO' };
  const adminTarget = makeReadOnlyPreflightPrisma();
  const adminReport = await runReadOnlyPreflight({
    config: adminConfig, prisma: adminTarget.prisma, validateRootCertificate: async () => undefined,
    checkCredentialDestination: async () => undefined,
  });
  assert.equal(adminReport.ready, false);
  assert.equal(adminReport.checks.find((check) => check.name === 'ADMIN_ANO exclusion')?.status, 'PASS');
  assert.equal(adminTarget.calls.transactions, 0, 'ADMIN_ANO cannot enter shared-staging preflight');

  const noProofReadOnlyDb = makeReadOnlyPreflightPrisma({ proof: null });
  const noProofReport = await runReadOnlyPreflight({
    config, prisma: noProofReadOnlyDb.prisma, expectedAddresses: ['203.0.113.10'],
    validateRootCertificate: async () => undefined, checkCredentialDestination: async () => undefined,
  });
  assert.equal(noProofReport.ready, false);
  assert.equal(noProofReadOnlyDb.calls.otpReads, 1);
  assert.equal(noProofReadOnlyDb.calls.writes, 0, 'read-only preflight never consumes an OTP proof');

  const specs = buildAccountSpecs(emails);
  assert.equal(specs.length, 4);
  assert.deepEqual(specs.map((spec) => spec.role), ['CADET', 'SENIOR', 'PLATOON_SENIOR', 'DRILL_INSTRUCTOR']);
  assert.equal(specs.find((spec) => spec.role === 'CADET')?.emailVerified, true);
  assert.deepEqual(specs.map((spec) => spec.email), Object.values(emails));
  assert.equal(new Set(specs.map((spec) => spec.email)).size, 4);
  const normalizedGmailAliases = buildAccountSpecs({
    CADET: '  TESTPHASE44NCC+NCC-TEST-CADET@GMAIL.COM ',
    SENIOR: ' Authorized.Senior.Test@GMAIL.COM ',
    PLATOON_SENIOR: 'testphase44ncc+ncc-test-platoon-senior@gmail.com',
    DRILL_INSTRUCTOR: 'testphase44ncc+ncc-test-drill-instructor@gmail.com',
  });
  assert.deepEqual(normalizedGmailAliases.map((spec) => spec.email), Object.values(emails));
  assert.throws(() => buildAccountSpecs({ ...emails, SENIOR: emails.CADET }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, CADET: 'person@aitpune.edu.in' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, CADET: 'testphase44ncc+ncc-test-senior@gmail.com' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, CADET: 'testphase44ncc+ncc-test-cadet@googlemail.com' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, DRILL_INSTRUCTOR: 'differentgmailuser+ncc-test-drill-instructor@gmail.com' }), /TEST_GMAIL_USERNAME_MISMATCH/);
  assert.throws(() => buildAccountSpecs({ ...emails, CADET: 'test..phase44ncc+ncc-test-cadet@gmail.com' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, SENIOR: 'authorized.senior.test+ncc-test-senior@gmail.com' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.throws(() => buildAccountSpecs({ ...emails, SENIOR: 'testphase44ncc@gmail.com' }), /TEST_GMAIL_INBOXES_MUST_BE_DISTINCT/);
  assert.throws(() => buildAccountSpecs({ ...emails, CADET: undefined as any }), /TEST_EMAIL_CONFIG_INVALID/);

  // Successful mocked creation: no real DB or filesystem is used.
  const successful = makeTransaction();
  const successStore = makeCredentialStore();
  const successfulResult = await provisionSyntheticStagingAccounts({
    prisma: { $transaction: async (callback: any) => callback(successful.tx) }, config,
    schemaSnapshot: baselineSnapshot(), credentialsPath: fakeCredentialPath, credentialStore: successStore.store,
    passwordFactory: () => 'UnitOnly-NotForLogin-123456789', hashPassword: async (value) => `bcrypt-mock:${value}`, now: () => now,
  });
  assert.equal(successfulResult, 'created:CADET,SENIOR,PLATOON_SENIOR,DRILL_INSTRUCTOR');
  assert.equal(successful.created.length, 4);
  assert.equal(successful.links.senior.length, 1);
  assert.equal(successful.links.platoonSenior.length, 1);
  assert.equal(successful.links.drillInstructor.length, 1);
  assert.equal(successful.proofConsumed, 1);
  assert.equal(successful.proofFindWhere.destination, emails.CADET);
  assert.equal(successful.proofFindWhere.verifiedAt.lte, now);
  assert.equal(successful.proofFindWhere.proofExpiresAt.gt, now);
  assert.equal(successful.proofFindWhere.userId, null);
  assert.equal(successful.proofUpdateWhere.destination, emails.CADET);
  assert.equal(successful.proofUpdateWhere.otpHash, null);
  assert.equal(successful.proofUpdateWhere.verifiedAt.lte, now);
  assert.equal(successful.platoon.name, SYNTHETIC_PLATOON_NAME);
  assert.equal(successStore.state.writes, 1);
  assert.equal(successStore.state.removals, 0);
  assert.ok(successStore.state.contents.endsWith('\n'));
  assert.ok(successStore.state.contents.split('\n').length > 5, 'credential formatter uses actual line breaks');
  for (const user of successful.created) {
    assert.equal(user.data.status, 'ACTIVE');
    assert.equal(user.data.phone, null);
    assert.equal(user.data.passwordHash.startsWith('bcrypt-mock:'), true);
  }

  // Reserved platoon-name collision aborts before any write or credential-file creation.
  const collision = makeTransaction({ reservedPlatoonUsers: [{ id: 'existing-cadet', email: 'someone@unrelated.test' }] });
  const collisionStore = makeCredentialStore();
  await rejectsSafetyCode('SYNTHETIC_PLATOON_NAME_COLLISION', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(collision.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: collisionStore.store, now: () => now,
  }));
  assert.equal(collision.created.length, 0);
  assert.equal(collisionStore.state.writes, 0);
  const reservedEmailCollision = makeTransaction({ reservedPlatoonUsers: [{
    id: 'wrong-owner', email: emails.CADET, fullName: 'Existing account', regimentalNumber: 'EXISTING-REG',
    collegeRollNumber: 'EXISTING-ROLL', role: 'ADMIN_ANO', status: 'ACTIVE', emailVerified: true,
  }] });
  await rejectsSafetyCode('SYNTHETIC_PLATOON_NAME_COLLISION', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(reservedEmailCollision.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: makeCredentialStore().store, now: () => now,
  }));
  assert.equal(reservedEmailCollision.created.length, 0);

  // A verified-proof race is detected by a compare-and-set consume; owned credentials are cleaned.
  const proofConflict = makeTransaction({ proofUpdateCount: 0 });
  const proofConflictStore = makeCredentialStore();
  await rejectsSafetyCode('CADET_EMAIL_VERIFICATION_PROOF_CONFLICT', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(proofConflict.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: proofConflictStore.store, passwordFactory: () => 'UnitOnly-NotForLogin-123456789', hashPassword: async (value) => `hash:${value}`, now: () => now,
  }));
  assert.equal(proofConflict.created.length, 0);
  assert.equal(proofConflictStore.state.removals, 1);
  assert.equal(proofConflictStore.exists, false);

  // Missing/stale proof and file-write failure never permit user writes.
  const noProof = makeTransaction({ proof: null });
  const noProofStore = makeCredentialStore();
  await rejectsSafetyCode('CURRENT_CADET_EMAIL_VERIFICATION_PROOF_REQUIRED', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(noProof.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: noProofStore.store, now: () => now,
  }));
  assert.equal(noProofStore.state.writes, 0);
  const writeFailure = makeTransaction();
  const writeFailureStore = makeCredentialStore({ writeError: true });
  await rejectsSafetyCode('CREDENTIAL_FILE_WRITE_FAILED', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(writeFailure.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: writeFailureStore.store, now: () => now,
  }));
  assert.equal(writeFailure.created.length, 0);

  // A failed Prisma transaction rolls back DB writes and removes only this invocation's file.
  const transactionFailure = makeTransaction();
  const transactionFailureStore = makeCredentialStore();
  await rejectsSafetyCode('PROVISIONING_TRANSACTION_FAILED', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: async (callback: any) => { try { await callback(transactionFailure.tx); throw new Error('simulated rollback'); } catch (error) { transactionFailure.rollback(); throw error; } } },
    config, schemaSnapshot: baselineSnapshot(), credentialsPath: fakeCredentialPath, credentialStore: transactionFailureStore.store,
    passwordFactory: () => 'UnitOnly-NotForLogin-123456789', hashPassword: async (value) => `hash:${value}`, now: () => now,
  }));
  assert.equal(transactionFailureStore.state.removals, 1);
  assert.equal(transactionFailureStore.exists, false);
  assert.equal(transactionFailure.created.length, 0);
  assert.equal(transactionFailure.links.senior.length + transactionFailure.links.platoonSenior.length + transactionFailure.links.drillInstructor.length, 0);
  assert.equal(transactionFailure.platoon, null);

  const cleanupFailure = makeTransaction();
  const cleanupFailureStore = makeCredentialStore({ removeError: true });
  await rejectsSafetyCode('CREDENTIAL_CLEANUP_FAILED', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: async (callback: any) => { try { await callback(cleanupFailure.tx); throw new Error('simulated rollback'); } catch (error) { cleanupFailure.rollback(); throw error; } } },
    config, schemaSnapshot: baselineSnapshot(), credentialsPath: fakeCredentialPath, credentialStore: cleanupFailureStore.store,
    passwordFactory: () => 'UnitOnly-NotForLogin-123456789', hashPassword: async (value) => `hash:${value}`, now: () => now,
  }));
  assert.equal(cleanupFailureStore.state.removals, 1);

  // Exact existing set is read-only; missing credentials is reported distinctly.
  const existingUsers = specs.map((spec, index) => ({ id: `existing-${index}`, ...spec, status: 'ACTIVE', platoonName: SYNTHETIC_PLATOON_NAME }));
  const existingPlatoon = { id: 'existing-platoon', name: SYNTHETIC_PLATOON_NAME, description: 'Synthetic isolated scope for NCC Phase 4.4 acceptance tests.' };
  const completeTx: any = {
    user: { findMany: async () => existingUsers },
    platoon: { findUnique: async () => existingPlatoon },
    seniorAssignment: { findMany: async () => [{ seniorId: 'existing-1', cadetId: 'existing-0' }] },
    platoonSeniorAssignment: { findMany: async () => [{ platoonSeniorId: 'existing-2', platoonId: existingPlatoon.id }] },
    drillInstructorAssignment: { findMany: async () => [{ drillInstructorId: 'existing-3', platoonId: existingPlatoon.id }] },
  };
  const completeStore = makeCredentialStore({ exists: false });
  const completeResult = await provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(completeTx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: completeStore.store,
  });
  assert.equal(completeResult, 'already-present-credentials-unavailable');
  assert.equal(completeStore.state.writes, 0);

  const existingWithCredentialsStore = makeCredentialStore({ exists: true });
  const existingWithCredentials = await provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(completeTx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: existingWithCredentialsStore.store,
  });
  assert.equal(existingWithCredentials, 'already-present');
  assert.equal(existingWithCredentialsStore.state.writes, 0);

  const partialStore = makeCredentialStore();
  const partialTx = makeTransaction({ existingUsers: [existingUsers[0]] });
  await rejectsSafetyCode('SYNTHETIC_ACCOUNT_SET_PARTIAL_OR_CONFLICTING', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(partialTx.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: partialStore.store,
  }));
  assert.equal(partialStore.state.writes, 0);

  const seniorEmailCollision = makeTransaction({ existingUsers: [{
    id: 'existing-senior-email-owner', email: emails.SENIOR, fullName: 'Existing account',
    regimentalNumber: 'EXISTING-REG', collegeRollNumber: 'EXISTING-ROLL', role: 'CADET',
    status: 'ACTIVE', emailVerified: true, platoonName: 'Other Platoon',
  }] });
  const seniorCollisionStore = makeCredentialStore();
  await rejectsSafetyCode('SENIOR_EMAIL_ALREADY_IN_USE', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(seniorEmailCollision.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: seniorCollisionStore.store,
  }));
  assert.equal(seniorEmailCollision.created.length, 0);
  assert.equal(seniorCollisionStore.state.writes, 0, 'Senior email collision aborts before credentials are written');

  const conflictingStore = makeCredentialStore();
  const conflictingTx = makeTransaction({ existingUsers: [{ ...existingUsers[0], role: 'ADMIN_ANO' }] });
  await rejectsSafetyCode('SYNTHETIC_ACCOUNT_SET_PARTIAL_OR_CONFLICTING', () => provisionSyntheticStagingAccounts({
    prisma: { $transaction: (callback: any) => callback(conflictingTx.tx) }, config, schemaSnapshot: baselineSnapshot(),
    credentialsPath: fakeCredentialPath, credentialStore: conflictingStore.store,
  }));
  assert.equal(conflictingStore.state.writes, 0);

  const credentialText = formatCredentials(specs, new Map(specs.map((spec) => [spec.role, 'in-memory-placeholder-only'])));
  assert.equal(credentialText.includes('\\n'), false);
  console.log('[PASS] Provisioning safety unit tests (mocked Prisma and in-memory credential store; no database, account, or credential file created).');
}

run().catch((error) => {
  console.error(error instanceof ProvisioningSafetyError ? `[FAIL] ${error.safeCode}` : '[FAIL] STAGING_TEST_PROVISIONING_TEST_FAILED');
  process.exitCode = 1;
});
