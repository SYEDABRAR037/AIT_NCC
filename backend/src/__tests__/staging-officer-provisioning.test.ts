import assert from 'node:assert/strict';
import {
  buildOfficerSpecs,
  OFFICER_SCOPE_CADET_EMAIL,
  OFFICER_TEST_PLATOON_NAME,
  parseOfficerConfig,
  provisionStagingOfficerAccounts,
  type OfficerProvisioningConfig,
} from '../scripts/provisionStagingOfficerTestAccounts';
import { assertOfficerStagingTarget as assertOfficerTarget, CredentialFileStore, EXPECTED_PROJECT_REF, SchemaSnapshot } from '../scripts/provisionStagingTestAccounts';

const configText = [
  'NCC_STAGING_OFFICERS_PROVISIONING_ENABLED=true',
  `NCC_STAGING_OFFICERS_EXPECTED_PROJECT_REF=${EXPECTED_PROJECT_REF}`,
  `NCC_STAGING_OFFICERS_DATABASE_URL=postgresql://postgres:dummy-test-password@db.${EXPECTED_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require&sslaccept=strict&sslrootcert=%2Ftmp%2Ftest-ca.pem`,
  'NCC_STAGING_OFFICERS_SSL_ROOT_CERT=/tmp/test-ca.pem',
  'NCC_STAGING_OFFICERS_TEST_ROLES=SENIOR,PLATOON_SENIOR',
  'NCC_STAGING_OFFICERS_TEST_EMAIL_SENIOR=senior.test@ncc.local.test',
  'NCC_STAGING_OFFICERS_TEST_EMAIL_PLATOON_SENIOR=phase44dedicated+ncc-test-platoon-senior@gmail.com',
].join('\n');

function validSnapshot(): SchemaSnapshot {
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
    phase21Migration: [],
    migrationLedgerAvailable: true,
  };
}

function mockStore() {
  const state = { contents: '', writes: 0, removals: 0 };
  const store: CredentialFileStore = {
    exists: async () => false,
    createAtomic: async (filePath, contents) => {
      state.contents = contents;
      state.writes += 1;
      return { path: filePath, device: 1, inode: 1 };
    },
    removeOwned: async () => { state.removals += 1; state.contents = ''; },
  };
  return { state, store };
}

function emptyPrisma(options: { collidingIdentifier?: any; reservedPlatoonUser?: any } = {}) {
  const writes: string[] = [];
  let userFindCalls = 0;
  const tx = {
    user: {
      findMany: async ({ where }: any) => {
        userFindCalls += 1;
        if (where?.OR && options.collidingIdentifier) return [options.collidingIdentifier];
        if (where?.platoonName && options.reservedPlatoonUser) return [options.reservedPlatoonUser];
        return [];
      },
      create: async ({ data }: any) => { writes.push(`user:${data.role}`); return { id: `user-${writes.length}` }; },
    },
    platoon: {
      findUnique: async () => null,
      create: async () => { writes.push('platoon'); return { id: 'test-platoon', name: OFFICER_TEST_PLATOON_NAME }; },
    },
    seniorAssignment: {
      findMany: async () => [],
      create: async () => { writes.push('senior-assignment'); },
    },
    platoonSeniorAssignment: {
      findMany: async () => [],
      create: async () => { writes.push('platoon-senior-assignment'); },
    },
    drillInstructorAssignment: { findMany: async () => [] },
  };
  const prisma = { $transaction: (callback: (transaction: any) => unknown) => callback(tx) };
  return { prisma, writes };
}

async function run(): Promise<void> {
  const config = parseOfficerConfig(configText);
  assert.equal(config.seniorEmail, 'senior.test@ncc.local.test');
  assert.equal(config.platoonSeniorEmail, 'phase44dedicated+ncc-test-platoon-senior@gmail.com');
  assert.doesNotThrow(() => assertOfficerTarget({ ...config, roles: config.roles }));

  const specs = buildOfficerSpecs(config);
  assert.deepEqual(specs.map(({ role }) => role), ['SENIOR', 'PLATOON_SENIOR']);
  assert.equal(specs[0].email, 'senior.test@ncc.local.test');
  assert.equal(specs[0].regimentalNumber, 'senior.test');
  assert.equal(specs[1].regimentalNumber, 'platoon.senior.test');
  assert.throws(() => buildOfficerSpecs({ ...config, roles: 'SENIOR,PLATOON_SENIOR,ADMIN_ANO' }), /EXPLICIT_OFFICER_ROLE_SET_REQUIRED/);
  assert.throws(() => buildOfficerSpecs({ ...config, seniorEmail: 'syedabrar190507@gmail.com' }), /SENIOR_TEST_EMAIL_MUST_USE_RESERVED_SYNTHETIC_IDENTITY/);
  assert.throws(() => buildOfficerSpecs({ ...config, platoonSeniorEmail: 'phase44dedicated@gmail.com' }), /TEST_EMAIL_CONFIG_INVALID/);
  assert.doesNotThrow(() => buildOfficerSpecs({ ...config, platoonSeniorEmail: 'platoon.senior.test@ncc.local.test' }));

  const { prisma, writes } = emptyPrisma();
  const credentials = mockStore();
  const generated: string[] = [];
  // The transaction mock deliberately has no otpChallenge model: provisioning officers must not
  // require, select, or consume the Cadet registration-email proof.
  assert.equal(await provisionStagingOfficerAccounts({
    prisma,
    config,
    schemaSnapshot: validSnapshot(),
    credentialsPath: '/private/test-credentials.txt',
    credentialStore: credentials.store,
    passwordFactory: () => { const value = `Test!Strong-${generated.length + 1}-${'x'.repeat(28)}`; generated.push(value); return value; },
    hashPassword: async (password) => `bcrypt-hash-for-${password.length}`,
  }), 'created:SENIOR,PLATOON_SENIOR');
  assert.equal(generated.length, 2);
  assert.equal(credentials.state.writes, 1);
  assert.match(credentials.state.contents, /Role: SENIOR/);
  assert.match(credentials.state.contents, /Login Username: senior\.test/);
  assert.match(credentials.state.contents, /Role: PLATOON_SENIOR/);
  assert.doesNotMatch(credentials.state.contents, /ADMIN_ANO|CADET|phase44-officer-scope-cadet/);
  assert.deepEqual(writes, ['platoon', 'user:SENIOR', 'user:PLATOON_SENIOR', 'user:CADET', 'senior-assignment', 'platoon-senior-assignment']);
  assert.ok(!writes.includes('user:ADMIN_ANO'));
  assert.ok(OFFICER_SCOPE_CADET_EMAIL.endsWith('@ncc.local.test'));

  const conflict = emptyPrisma({ reservedPlatoonUser: { id: 'existing', email: 'existing@example.test', role: 'CADET' } });
  const conflictCredentials = mockStore();
  await assert.rejects(provisionStagingOfficerAccounts({
    prisma: conflict.prisma,
    config,
    schemaSnapshot: validSnapshot(),
    credentialsPath: '/private/test-credentials.txt',
    credentialStore: conflictCredentials.store,
  }), /OFFICER_PLATOON_COLLISION/);
  assert.deepEqual(conflict.writes, []);
  assert.equal(conflictCredentials.state.writes, 0);

  const seniorCollision = emptyPrisma({ collidingIdentifier: { id: 'existing', email: config.seniorEmail, role: 'SENIOR' } });
  await assert.rejects(provisionStagingOfficerAccounts({
    prisma: seniorCollision.prisma,
    config,
    schemaSnapshot: validSnapshot(),
    credentialsPath: '/private/test-credentials.txt',
    credentialStore: mockStore().store,
  }));
  assert.deepEqual(seniorCollision.writes, []);

  console.log('PASS staging officer account provisioning mock tests');
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : 'OFFICER_TEST_FAILED');
  process.exitCode = 1;
});
