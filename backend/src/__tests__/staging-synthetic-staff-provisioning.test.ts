import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EXPECTED_DATABASE_HOST, EXPECTED_PROJECT_REF, type CredentialFileStore, type SchemaSnapshot } from '../scripts/provisionStagingTestAccounts';
import {
  buildStagingStaffSpecs,
  provisionStagingSyntheticStaff,
  runStagingStaffPreflight,
} from '../scripts/provisionStagingSyntheticStaffAccounts';
import { STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS, STAGING_OFFICER_TEST_CONSTANTS } from '../services/syntheticTestAuthPolicy';
import { resolveExpectedStagingAddresses } from '../scripts/provisionStagingTestAccounts';

const config: any = {
  enabled: 'true',
  expectedProjectRef: EXPECTED_PROJECT_REF,
  databaseUrl: `postgresql://postgres:test-only@${EXPECTED_DATABASE_HOST}:5432/postgres?sslmode=require&sslaccept=strict&sslrootcert=%2Ftmp%2Fca.pem`,
  sslRootCertPath: '/tmp/ca.pem',
  roles: 'SENIOR,PLATOON_SENIOR',
  seniorEmail: 'senior.test@ncc.local.test',
  platoonSeniorEmail: 'platoon.senior.test@ncc.local.test',
};

function schemaSnapshot(): SchemaSnapshot {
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
      ['SeniorAssignment', 'cadetId'], ['PlatoonSeniorAssignment', 'platoonSeniorId, platoonId'], ['DrillInstructorAssignment', 'drillInstructorId, platoonId'],
    ].map(([tableName, columns]) => ({ tableName, indexDefinition: `CREATE UNIQUE INDEX ON public."${tableName}" USING btree (${columns.split(', ').map((column) => `"${column}"`).join(', ')})` })),
    foreignKeys: [
      ['SeniorAssignment', 'seniorId', 'User'], ['SeniorAssignment', 'cadetId', 'User'],
      ['PlatoonSeniorAssignment', 'platoonSeniorId', 'User'], ['PlatoonSeniorAssignment', 'platoonId', 'Platoon'],
      ['DrillInstructorAssignment', 'drillInstructorId', 'User'], ['DrillInstructorAssignment', 'platoonId', 'Platoon'],
    ].map(([tableName, source, target]) => ({ tableName, constraintDefinition: `FOREIGN KEY ("${source}") REFERENCES "${target}"(id) ON DELETE CASCADE` })),
    enumValues: [...['CADET', 'SENIOR', 'PLATOON_SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].map((value) => ({ enumName: 'Role', value })), { enumName: 'AccountStatus', value: 'ACTIVE' }, { enumName: 'OtpPurpose', value: 'REGISTRATION_EMAIL' }],
    phase21Migration: [],
    migrationLedgerAvailable: true,
  };
}

function fakePrisma(options: { collision?: boolean; failAdminCreate?: boolean; failWithCode?: string; serverAddress: string }) {
  const writes: any[] = [];
  const queryText: string[] = [];
  let userQueries = 0;
  const tx: any = {
    $executeRaw: async (strings: TemplateStringsArray) => { queryText.push(strings.join('')); return 0; },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const query = strings.join('');
      queryText.push(query);
      if (query.includes('current_database()')) return [{ databaseName: 'postgres', currentUser: 'postgres', currentSchema: 'public', serverAddress: options.serverAddress, serverPort: 5432, versionNum: 170012, usingTls: true }];
      if (query.includes('information_schema.columns')) return schemaSnapshot().columns;
      if (query.includes('FROM pg_indexes')) return schemaSnapshot().uniqueIndexes;
      if (query.includes('pg_constraint')) return schemaSnapshot().foreignKeys;
      if (query.includes('FROM pg_type')) return schemaSnapshot().enumValues;
      if (query.includes('"_prisma_migrations"')) return [];
      throw new Error('unexpected mocked query');
    },
    user: {
      findMany: async ({ where }: any) => {
        userQueries += 1;
        assert.ok(Array.isArray(where.OR));
        return options.collision ? [{ id: 'preexisting-id' }] : [];
      },
      create: async ({ data }: any) => {
        if (options.failAdminCreate && data.role === 'ADMIN_ANO') throw new Error('injected transaction failure');
        writes.push(data);
        return { id: `new-${writes.length}` };
      },
    },
  };
  return { prisma: { $transaction: async (callback: (transaction: any) => Promise<unknown>) => {
    if (options.failWithCode) throw Object.assign(new Error('synthetic safe database failure'), { code: options.failWithCode });
    const writeCount = writes.length;
    try { return await callback(tx); }
    catch (error) { writes.splice(writeCount); throw error; }
  } }, writes, queryText, get userQueries() { return userQueries; } };
}

function credentialStore() {
  const state = { content: '', creates: 0, removals: 0 };
  const store: CredentialFileStore = {
    exists: async () => false,
    createAtomic: async (filePath, contents) => { state.content = contents; state.creates += 1; return { path: filePath, device: 1, inode: 9 }; },
    removeOwned: async () => { state.removals += 1; state.content = ''; },
  };
  return { state, store };
}

async function run(): Promise<void> {
  const specs = buildStagingStaffSpecs(config);
  assert.deepEqual(specs.map((spec) => [spec.role, spec.username, spec.email]), [
    ['SENIOR', 'senior.test', 'senior.test@ncc.local.test'],
    ['ADMIN_ANO', 'admin.ano.test', 'admin.ano.test@ncc.local.test'],
  ]);
  assert.equal(specs[0].platoonName, STAGING_OFFICER_TEST_CONSTANTS.platoonName);
  assert.equal(specs[1].platoonName, STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName);

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'ncc-staff-preflight-'));
  await chmod(tempDirectory, 0o700);
  const credentialsPath = path.join(tempDirectory, 'credentials.txt');
  try {
    const preflightDb = fakePrisma({ serverAddress: '198.51.100.7' });
    const preflight = await runStagingStaffPreflight({
      config, prisma: preflightDb.prisma, expectedAddresses: ['198.51.100.7'],
      validateCa: async () => undefined, credentialsPath,
    });
    assert.equal(preflight.ready, true);
    assert.ok(preflightDb.queryText.some((query) => query.includes('SET TRANSACTION READ ONLY')));
    assert.equal(preflightDb.writes.length, 0);
    await assert.rejects(stat(credentialsPath));

    const collisionDb = fakePrisma({ collision: true, serverAddress: '198.51.100.7' });
    const collisionPreflight = await runStagingStaffPreflight({
      config, prisma: collisionDb.prisma, expectedAddresses: ['198.51.100.7'],
      validateCa: async () => undefined, credentialsPath,
    });
    assert.equal(collisionPreflight.ready, false);
    assert.equal(collisionDb.writes.length, 0);
    await assert.rejects(stat(credentialsPath));

    const rejectedAuthDb = fakePrisma({ failWithCode: 'P1000', serverAddress: '198.51.100.7' });
    const rejectedAuthPreflight = await runStagingStaffPreflight({
      config, prisma: rejectedAuthDb.prisma, expectedAddresses: ['198.51.100.7'],
      validateCa: async () => undefined, credentialsPath,
    });
    assert.equal(rejectedAuthPreflight.ready, false);
    assert.ok(rejectedAuthPreflight.checks.some((check) => check.detail === 'STAGING_DATABASE_AUTHENTICATION_REJECTED'));
    assert.equal(rejectedAuthDb.writes.length, 0);
    await assert.rejects(stat(credentialsPath));
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }

  const addresses = await resolveExpectedStagingAddresses();
  const successDb = fakePrisma({ serverAddress: addresses[0] });
  const successCredentials = credentialStore();
  let passwordNumber = 0;
  const result = await provisionStagingSyntheticStaff({
    config, prisma: successDb.prisma, schemaSnapshot: schemaSnapshot(), credentialsPath: '/private/staff-creds.txt',
    credentialStore: successCredentials.store,
    passwordFactory: () => `Synthetic!Long-Password-${++passwordNumber}-WithMoreChars`,
    hashPassword: async (password) => `bcrypt:${password.length}`,
  });
  assert.equal(result, 'created:SENIOR,ADMIN_ANO');
  assert.equal(passwordNumber, 2);
  assert.deepEqual(successDb.writes.map((row) => [row.role, row.email, row.regimentalNumber]), [
    ['SENIOR', 'senior.test@ncc.local.test', 'senior.test'],
    ['ADMIN_ANO', 'admin.ano.test@ncc.local.test', 'admin.ano.test'],
  ]);
  assert.ok(successDb.writes.every((row) => row.status === 'ACTIVE' && row.emailVerified === false && row.passwordHash.startsWith('bcrypt:')));
  assert.ok(!successDb.queryText.some((query) => /UPDATE|DELETE|INSERT/i.test(query)));
  assert.ok(successCredentials.state.content.includes('Login username: senior.test'));
  assert.ok(successCredentials.state.content.includes('Login username: admin.ano.test'));
  assert.equal(successCredentials.state.creates, 1);
  assert.equal(successCredentials.state.removals, 0);

  const collisionDb = fakePrisma({ collision: true, serverAddress: addresses[0] });
  const collisionCredentials = credentialStore();
  await assert.rejects(provisionStagingSyntheticStaff({ config, prisma: collisionDb.prisma, schemaSnapshot: schemaSnapshot(), credentialsPath: '/private/staff-creds.txt', credentialStore: collisionCredentials.store }), /SYNTHETIC_STAFF_IDENTIFIER_COLLISION/);
  assert.equal(collisionDb.writes.length, 0);
  assert.equal(collisionCredentials.state.creates, 0);

  const failedDb = fakePrisma({ failAdminCreate: true, serverAddress: addresses[0] });
  const failedCredentials = credentialStore();
  await assert.rejects(provisionStagingSyntheticStaff({ config, prisma: failedDb.prisma, schemaSnapshot: schemaSnapshot(), credentialsPath: '/private/staff-creds.txt', credentialStore: failedCredentials.store, passwordFactory: () => 'Synthetic!Long-Password-Injected-Failure', hashPassword: async () => 'hash' }), /STAGING_STAFF_PROVISIONING_TRANSACTION_FAILED/);
  assert.equal(failedDb.writes.length, 0);
  assert.equal(failedCredentials.state.removals, 1);

  console.log('PASS synthetic staging Senior/Admin create-only provisioning tests');
}

run().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'SYNTHETIC_STAFF_PROVISIONING_TEST_FAILED'); process.exitCode = 1; });
