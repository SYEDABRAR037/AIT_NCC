import './test-isolation-guard';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { lockBiometricSubjectLifecycle } from '../services/biometricLifecycleLock.service';

async function run(): Promise<void> {
  const queries: Prisma.Sql[] = [];
  const tx = {
    $queryRaw: async (query: Prisma.Sql) => {
      queries.push(query);
      return query.sql.includes('public."User"') ? [{ id: 'SYNTH-C1' }] : [];
    },
  } as unknown as Prisma.TransactionClient;

  assert.equal(await lockBiometricSubjectLifecycle(tx, 'SYNTH-C1'), true);
  assert.equal(queries.length, 3, 'all lifecycle locks are acquired before checking or mutating state');
  assert.match(queries[0].sql, /public\."User"[\s\S]*FOR UPDATE/);
  assert.match(queries[1].sql, /public\."BiometricEnrollment"[\s\S]*FOR UPDATE/);
  assert.match(queries[2].sql, /public\."BiometricConsent"[\s\S]*ORDER BY "id"\s+FOR UPDATE/);
  assert.deepEqual(queries.map((query) => query.values), [['SYNTH-C1'], ['SYNTH-C1'], ['SYNTH-C1']]);

  queries.length = 0;
  const missingSubject = {
    $queryRaw: async (query: Prisma.Sql) => { queries.push(query); return []; },
  } as unknown as Prisma.TransactionClient;
  assert.equal(await lockBiometricSubjectLifecycle(missingSubject, 'MISSING-C1'), false);
  assert.equal(queries.length, 1, 'do not lock or inspect biometric rows for a missing subject');

  // Exercise the serialization contract without a database. Each fake
  // transaction models PostgreSQL retaining its User FOR UPDATE lock until
  // commit. This tests ordering at call sites, not PostgreSQL itself.
  let tail = Promise.resolve();
  let consentActive = true;
  let enrollmentVersion = 'ENROLLMENT-1';
  let attendanceMarked = false;
  let scanStarted!: () => void;
  const started = new Promise<void>((resolve) => { scanStarted = resolve; });
  let releaseScan!: () => void;
  const allowScanCommit = new Promise<void>((resolve) => { releaseScan = resolve; });
  const fakeTransaction = () => {
    let unlock: () => void = () => {};
    const transaction = {
      $queryRaw: async (query: Prisma.Sql) => {
        if (query.sql.includes('public."User"')) {
          const predecessor = tail;
          let unlockNext!: () => void;
          tail = new Promise<void>((resolve) => { unlockNext = resolve; });
          await predecessor;
          unlock = unlockNext;
          return [{ id: 'SYNTH-C1' }];
        }
        return [];
      },
      release: () => unlock(),
    };
    return transaction;
  };

  const scan = async (holdBeforeCommit = false) => {
    const transaction = fakeTransaction();
    try {
      await lockBiometricSubjectLifecycle(transaction as unknown as Prisma.TransactionClient, 'SYNTH-C1');
      if (!consentActive || enrollmentVersion !== 'ENROLLMENT-1' || attendanceMarked) return false;
      if (holdBeforeCommit) { scanStarted(); await allowScanCommit; }
      attendanceMarked = true;
      return true;
    } finally { transaction.release(); }
  };
  const withdraw = async () => {
    const transaction = fakeTransaction();
    try {
      await lockBiometricSubjectLifecycle(transaction as unknown as Prisma.TransactionClient, 'SYNTH-C1');
      consentActive = false;
    } finally { transaction.release(); }
  };

  consentActive = true;
  attendanceMarked = false;
  const scanFirst = scan(true);
  await started;
  let withdrawalFinished = false;
  const withdrawalWaiting = withdraw().then(() => { withdrawalFinished = true; });
  await Promise.resolve();
  assert.equal(withdrawalFinished, false, 'withdrawal waits behind the in-flight attendance transaction lock');
  releaseScan();
  assert.equal(await scanFirst, true);
  await withdrawalWaiting;
  assert.equal(attendanceMarked, true, 'scan that owns the serialization lock commits before withdrawal');
  assert.equal(consentActive, false);

  // When revocation acquires the lock first, the later scan must see it.
  consentActive = true;
  attendanceMarked = false;
  const revokeFirst = fakeTransaction();
  await lockBiometricSubjectLifecycle(revokeFirst as unknown as Prisma.TransactionClient, 'SYNTH-C1');
  consentActive = false;
  const staleScan = scan();
  await Promise.resolve();
  revokeFirst.release();
  assert.equal(await staleScan, false);
  assert.equal(attendanceMarked, false, 'stale verification cannot mark attendance after revocation wins');

  // Re-enrollment and simultaneous scans use the same subject lock.
  consentActive = true;
  enrollmentVersion = 'ENROLLMENT-1';
  attendanceMarked = false;
  const replacementFirst = fakeTransaction();
  await lockBiometricSubjectLifecycle(replacementFirst as unknown as Prisma.TransactionClient, 'SYNTH-C1');
  enrollmentVersion = 'ENROLLMENT-2';
  const staleAfterReplacement = scan();
  await Promise.resolve();
  replacementFirst.release();
  assert.equal(await staleAfterReplacement, false, 'old proof cannot pass after the enrollment ID changes');

  enrollmentVersion = 'ENROLLMENT-1';
  attendanceMarked = false;
  const twoScans = await Promise.all([scan(), scan()]);
  assert.equal(twoScans.filter(Boolean).length, 1, 'serialized scans produce one attendance decision');
  console.log('[PASS] Consent, enrollment, and attendance transactions share parameterized User → Enrollment → Consent row locks.');
  console.log('[PASS] Mocked overlapping withdrawal/re-enrollment and duplicate scans serialize; this does not substitute for a PostgreSQL integration race test.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
