import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { lockBiometricSubjectLifecycle } from '../services/biometricLifecycleLock.service';

type Target = { host: string; port: number; database: string };
const TEST_DB_PREFIX = 'ncc_biometric_lock_test_';
const CADet = 'SYNTHETIC-CONTENT-C1';
const SESSION = 'SYNTHETIC-CONTENT-S1';
const OPERATOR = 'SYNTHETIC-CONTENT-SENIOR';
const LEASE = 'SYNTHETIC-LEASE-1';
const CONSENT = 'SYNTHETIC-CONSENT-1';
const ENROLLMENT = 'SYNTHETIC-ENROLLMENT-1';
const OLD_CIPHERTEXT = 'SYNTHETIC-ENCRYPTED-TEMPLATE-V1';

function targetFrom(value: string | undefined, key: string): Target {
  assert.ok(value, `${key} is required for this explicit PostgreSQL integration test`);
  const url = new URL(value!);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol), `${key} must be a PostgreSQL URL`);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  assert.ok(['127.0.0.1', '::1', 'localhost'].includes(host), `${key} must target loopback`);
  const port = Number(url.port || '5432');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, `${key} port is invalid`);
  assert.match(database, /^ncc_biometric_lock_test_[a-f0-9]{8}$/,
    `${key} database must use the dedicated disposable test-name prefix`);
  return { host, port, database };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 10_000,
  timeout: 15_000,
} as const;

const fingerprint = (ciphertext: string) => createHash('sha256').update(ciphertext, 'utf8').digest('hex');

async function execute(client: PrismaClient, query: Prisma.Sql): Promise<number> {
  return client.$executeRaw(query);
}

async function applyTestSchema(client: PrismaClient): Promise<void> {
  const prior = await client.$queryRaw<Array<{ relation: string | null }>>`
    SELECT to_regclass('public."User"')::text AS relation
  `;
  assert.equal(prior[0]?.relation, null, 'dedicated disposable database must not contain an existing User table');
  const ddl = [
    `CREATE TABLE public."User" ("id" text PRIMARY KEY)`,
    `CREATE TABLE public."BiometricConsent" (
      "id" text PRIMARY KEY, "subjectCadetId" text NOT NULL REFERENCES public."User"("id"),
      "purpose" text NOT NULL, "providerType" text NOT NULL DEFAULT 'SUBJECT', "revokedAt" timestamptz NULL
    )`,
    `CREATE TABLE public."BiometricEnrollment" (
      "id" text PRIMARY KEY, "cadetId" text NOT NULL UNIQUE REFERENCES public."User"("id"),
      "consentGrantId" text NULL REFERENCES public."BiometricConsent"("id"),
      "status" text NOT NULL, "encryptedTemplate" text NULL, "revokedAt" timestamptz NULL
    )`,
    `CREATE TABLE public."BiometricTemplate" (
      "cadetId" text PRIMARY KEY REFERENCES public."User"("id"), "descriptor" text NOT NULL
    )`,
    `CREATE TABLE public."TrainingSession" (
      "id" text PRIMARY KEY, "status" text NOT NULL, "activeOperatorId" text NOT NULL,
      "operatorLeaseToken" text NOT NULL, "operatorLockExpiresAt" timestamptz NOT NULL, "presentCount" integer NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE public."TrainingAttendance" (
      "id" text PRIMARY KEY, "sessionId" text NOT NULL REFERENCES public."TrainingSession"("id"),
      "cadetId" text NOT NULL REFERENCES public."User"("id"), UNIQUE ("sessionId", "cadetId")
    )`,
  ];
  for (const statement of ddl) await client.$executeRawUnsafe(statement);
}

async function resetFixture(client: PrismaClient): Promise<void> {
  await client.$executeRaw`DELETE FROM public."TrainingAttendance"`;
  await client.$executeRaw`DELETE FROM public."BiometricEnrollment"`;
  await client.$executeRaw`DELETE FROM public."BiometricTemplate"`;
  await client.$executeRaw`DELETE FROM public."BiometricConsent"`;
  await client.$executeRaw`DELETE FROM public."TrainingSession"`;
  await client.$executeRaw`DELETE FROM public."User"`;
  await client.$executeRaw`INSERT INTO public."User" ("id") VALUES (${CADet}), (${OPERATOR})`;
  await client.$executeRaw`INSERT INTO public."BiometricConsent" ("id", "subjectCadetId", "purpose")
    VALUES (${CONSENT}, ${CADet}, 'ATTENDANCE_1_TO_1')`;
  await client.$executeRaw`INSERT INTO public."BiometricEnrollment"
    ("id", "cadetId", "consentGrantId", "status", "encryptedTemplate")
    VALUES (${ENROLLMENT}, ${CADet}, ${CONSENT}, 'ENROLLED', ${OLD_CIPHERTEXT})`;
  await client.$executeRaw`INSERT INTO public."BiometricTemplate" ("cadetId", "descriptor")
    VALUES (${CADet}, ${OLD_CIPHERTEXT})`;
  await client.$executeRaw`INSERT INTO public."TrainingSession"
    ("id", "status", "activeOperatorId", "operatorLeaseToken", "operatorLockExpiresAt", "presentCount")
    VALUES (${SESSION}, 'ACTIVE', ${OPERATOR}, ${LEASE}, clock_timestamp() + interval '10 minutes', 0)`;
}

async function captureBinding(client: PrismaClient) {
  const rows = await client.$queryRaw<Array<{ enrollmentId: string; consentId: string; ciphertext: string }>>`
    SELECT e."id" AS "enrollmentId", c."id" AS "consentId", e."encryptedTemplate" AS ciphertext
    FROM public."BiometricEnrollment" e
    JOIN public."BiometricConsent" c ON c."id" = e."consentGrantId"
    WHERE e."cadetId" = ${CADet} AND e."status" = 'ENROLLED' AND e."revokedAt" IS NULL
      AND c."subjectCadetId" = ${CADet} AND c."purpose" = 'ATTENDANCE_1_TO_1'
      AND c."providerType" = 'SUBJECT' AND c."revokedAt" IS NULL
  `;
  assert.equal(rows.length, 1);
  return { enrollmentId: rows[0].enrollmentId, consentId: rows[0].consentId, fingerprint: fingerprint(rows[0].ciphertext) };
}

type Binding = Awaited<ReturnType<typeof captureBinding>>;

/** Mirrors the app's transaction order: common lifecycle locks, exact proof check,
 * create-only session/cadet write, then a lease/session compare-and-set. */
async function writeAttendance(client: PrismaClient, binding: Binding, beforeSessionCas?: () => Promise<void>): Promise<void> {
  await client.$transaction(async (tx) => {
    if (!(await lockBiometricSubjectLifecycle(tx, CADet))) throw new Error('SUBJECT_MISSING');
    const current = await tx.$queryRaw<Array<{ enrollmentId: string; consentId: string; ciphertext: string }>>`
      SELECT e."id" AS "enrollmentId", c."id" AS "consentId", e."encryptedTemplate" AS ciphertext
      FROM public."BiometricEnrollment" e
      JOIN public."BiometricConsent" c ON c."id" = e."consentGrantId"
      WHERE e."cadetId" = ${CADet} AND e."status" = 'ENROLLED' AND e."revokedAt" IS NULL
        AND c."id" = ${binding.consentId} AND c."subjectCadetId" = ${CADet}
        AND c."purpose" = 'ATTENDANCE_1_TO_1' AND c."providerType" = 'SUBJECT' AND c."revokedAt" IS NULL
        AND e."id" = ${binding.enrollmentId} AND e."consentGrantId" = ${binding.consentId}
    `;
    if (current.length !== 1 || fingerprint(current[0].ciphertext) !== binding.fingerprint) throw new Error('STALE_VERIFICATION_PROOF');
    const prior = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM public."TrainingAttendance" WHERE "sessionId" = ${SESSION} AND "cadetId" = ${CADet}
    `;
    if (prior.length) throw new Error('ALREADY_MARKED');
    await tx.$executeRaw`INSERT INTO public."TrainingAttendance" ("id", "sessionId", "cadetId")
      VALUES (${randomUUID()}, ${SESSION}, ${CADet})`;
    if (beforeSessionCas) await beforeSessionCas();
    const updated = await tx.$executeRaw`UPDATE public."TrainingSession"
      SET "presentCount" = "presentCount" + 1
      WHERE "id" = ${SESSION} AND "status" = 'ACTIVE' AND "activeOperatorId" = ${OPERATOR}
        AND "operatorLeaseToken" = ${LEASE} AND "operatorLockExpiresAt" > clock_timestamp()`;
    if (updated !== 1) throw new Error('SESSION_OR_LEASE_STALE');
  }, transactionOptions);
}

async function revoke(client: PrismaClient): Promise<void> {
  await client.$transaction(async (tx) => {
    if (!(await lockBiometricSubjectLifecycle(tx, CADet))) throw new Error('SUBJECT_MISSING');
    await tx.$executeRaw`UPDATE public."BiometricConsent" SET "revokedAt" = clock_timestamp()
      WHERE "subjectCadetId" = ${CADet} AND "purpose" = 'ATTENDANCE_1_TO_1' AND "revokedAt" IS NULL`;
    await tx.$executeRaw`UPDATE public."BiometricEnrollment" SET "status" = 'REVOKED',
      "encryptedTemplate" = NULL, "revokedAt" = clock_timestamp() WHERE "cadetId" = ${CADet}`;
    await tx.$executeRaw`DELETE FROM public."BiometricTemplate" WHERE "cadetId" = ${CADet}`;
  }, transactionOptions);
}

async function replaceEnrollment(client: PrismaClient): Promise<void> {
  await client.$transaction(async (tx) => {
    if (!(await lockBiometricSubjectLifecycle(tx, CADet))) throw new Error('SUBJECT_MISSING');
    const newConsent = `SYNTHETIC-CONSENT-${randomUUID()}`;
    await tx.$executeRaw`UPDATE public."BiometricConsent" SET "revokedAt" = clock_timestamp()
      WHERE "id" = ${CONSENT} AND "revokedAt" IS NULL`;
    await tx.$executeRaw`INSERT INTO public."BiometricConsent" ("id", "subjectCadetId", "purpose")
      VALUES (${newConsent}, ${CADet}, 'ATTENDANCE_1_TO_1')`;
    await tx.$executeRaw`UPDATE public."BiometricEnrollment" SET "id" = ${`SYNTHETIC-ENROLLMENT-${randomUUID()}`},
      "consentGrantId" = ${newConsent}, "status" = 'ENROLLED', "encryptedTemplate" = 'SYNTHETIC-ENCRYPTED-TEMPLATE-V2', "revokedAt" = NULL
      WHERE "cadetId" = ${CADet}`;
    await tx.$executeRaw`UPDATE public."BiometricTemplate" SET "descriptor" = 'SYNTHETIC-ENCRYPTED-TEMPLATE-V2'
      WHERE "cadetId" = ${CADet}`;
  }, transactionOptions);
}

async function countAttendance(client: PrismaClient): Promise<number> {
  const rows = await client.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count FROM public."TrainingAttendance" WHERE "sessionId" = ${SESSION} AND "cadetId" = ${CADet}
  `;
  return Number(rows[0].count);
}

async function waitUntilLockBlocked(observer: PrismaClient, pid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await observer.$queryRaw<Array<{ blocked: boolean }>>`
      SELECT cardinality(pg_blocking_pids(${pid}::integer)) > 0 AS blocked
    `;
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const diagnostics = await observer.$queryRaw<Array<{ pid: number; state: string; waitEventType: string | null; waitEvent: string | null; inTransaction: boolean; query: string }>>`
    SELECT pid, state, wait_event_type AS "waitEventType", wait_event AS "waitEvent",
      xact_start IS NOT NULL AS "inTransaction", left(query, 150) AS query
    FROM pg_stat_activity WHERE datname = current_database() AND (pid = ${pid} OR pid = pg_backend_pid()) ORDER BY pid
  `;
  console.error(`PostgreSQL lock wait diagnostic (local test PIDs/events only): ${JSON.stringify(diagnostics)}`);
  throw new Error('POSTGRES_LOCK_WAIT_NOT_OBSERVED');
}

async function beginMutation(client: PrismaClient, mutation: (tx: Prisma.TransactionClient) => Promise<void>) {
  const pidReady = deferred<number>();
  const completed = client.$transaction(async (tx) => {
    const pidRows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    pidReady.resolve(Number(pidRows[0].pid));
    await mutation(tx);
  }, transactionOptions);
  const pid = await pidReady.promise;
  return { pid, completed };
}

async function run(): Promise<void> {
  assert.equal(process.env.NODE_ENV, 'test', 'run only in the explicit test environment');
  assert.notEqual(process.env.PURE_MOCK_TEST, 'true', 'this integration test must use its separately preflighted local URL');
  for (const marker of [
    'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
    'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
    'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
  ]) assert.equal(process.env[marker], undefined, `hosted runtime marker ${marker} forbids this test`);
  const databaseUrl = process.env.DATABASE_URL;
  const directUrl = process.env.DIRECT_URL;
  const runtimeTarget = targetFrom(databaseUrl, 'DATABASE_URL');
  const directTarget = targetFrom(directUrl, 'DIRECT_URL');
  assert.deepEqual(runtimeTarget, directTarget, 'both Prisma URLs must identify the same loopback database');

  const clientUrl = new URL(databaseUrl!);
  clientUrl.searchParams.set('connection_limit', '1');
  const directClientUrl = new URL(directUrl!);
  directClientUrl.searchParams.set('connection_limit', '1');
  const observer = new PrismaClient({ datasourceUrl: directClientUrl.toString() });
  const attendance = new PrismaClient({ datasourceUrl: clientUrl.toString() });
  const mutator = new PrismaClient({ datasourceUrl: clientUrl.toString() });
  let schemaCreated = false;

  try {
    const identity = await observer.$queryRaw<Array<{ database: string; host: string; port: number; version: string }>>`
      SELECT current_database() AS database, inet_server_addr()::text AS host,
        inet_server_port() AS port, current_setting('server_version') AS version
    `;
    assert.equal(identity[0].database, runtimeTarget.database);
    console.log(`LOCAL_TEST_POSTGRES=${identity[0].version}; CLIENT_LOOPBACK=${runtimeTarget.host}:${runtimeTarget.port}; SERVER=${identity[0].host}:${identity[0].port}; DATABASE=${identity[0].database}`);
    await applyTestSchema(observer);
    schemaCreated = true;

    // A. Attendance holds all lifecycle locks through its write; overlapping
    // withdrawal is observed waiting and commits after attendance commits.
    await resetFixture(observer);
    let scanAcquired = deferred<void>();
    let allowScanCommit = deferred<void>();
    const firstScan = writeAttendance(attendance, await captureBinding(observer), async () => {
      scanAcquired.resolve();
      await allowScanCommit.promise;
    });
    await scanAcquired.promise;
    const withdrawalAfterScan = await beginMutation(mutator, async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
      await tx.$executeRaw`UPDATE public."BiometricConsent" SET "revokedAt" = clock_timestamp()
        WHERE "subjectCadetId" = ${CADet} AND "revokedAt" IS NULL`;
    });
    await waitUntilLockBlocked(observer, withdrawalAfterScan.pid);
    allowScanCommit.resolve();
    await firstScan;
    await withdrawalAfterScan.completed;
    assert.equal(await countAttendance(observer), 1);
    console.log('[PASS A] Attendance acquired the subject/enrollment/consent locks first; PostgreSQL blocked withdrawal until attendance committed, then withdrawal committed.');

    // B. Consent withdrawal commits before a later attendance transaction.
    await resetFixture(observer);
    const staleProofB = await captureBinding(observer);
    await revoke(mutator);
    await assert.rejects(writeAttendance(attendance, staleProofB), /STALE_VERIFICATION_PROOF/);
    assert.equal(await countAttendance(observer), 0);
    console.log('[PASS B] Withdrawal committed first; the later attendance transaction saw revoked consent/enrollment and wrote no attendance.');

    // C. Re-enrollment begins first and holds the same lock while an old proof waits.
    await resetFixture(observer);
    const staleProofC = await captureBinding(observer);
    const replacementLocked = deferred<void>();
    const allowReplacementCommit = deferred<void>();
    const replacement = mutator.$transaction(async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
      replacementLocked.resolve();
      await allowReplacementCommit.promise;
      const newConsent = 'SYNTHETIC-CONSENT-REPLACEMENT';
      await tx.$executeRaw`UPDATE public."BiometricConsent" SET "revokedAt" = clock_timestamp() WHERE "id" = ${CONSENT}`;
      await tx.$executeRaw`INSERT INTO public."BiometricConsent" ("id", "subjectCadetId", "purpose") VALUES (${newConsent}, ${CADet}, 'ATTENDANCE_1_TO_1')`;
      await tx.$executeRaw`UPDATE public."BiometricEnrollment" SET "id" = 'SYNTHETIC-ENROLLMENT-REPLACEMENT', "consentGrantId" = ${newConsent}, "encryptedTemplate" = 'SYNTHETIC-ENCRYPTED-TEMPLATE-REPLACEMENT' WHERE "cadetId" = ${CADet}`;
    }, transactionOptions);
    await replacementLocked.promise;
    const waitingOldScan = await beginMutation(attendance, async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
    });
    await waitUntilLockBlocked(observer, waitingOldScan.pid);
    allowReplacementCommit.resolve();
    await replacement;
    await assert.rejects(waitingOldScan.completed, /40001|P2034/,
      'serializable transaction that waited on a changed lifecycle row must fail closed');
    const replacementBinding = await captureBinding(observer);
    assert.notEqual(replacementBinding.enrollmentId, staleProofC.enrollmentId);
    assert.notEqual(replacementBinding.fingerprint, staleProofC.fingerprint);
    assert.equal(await countAttendance(observer), 0);
    console.log('[PASS C] Re-enrollment serialized ahead of a waiting old verification; enrollment ID and ciphertext fingerprint changed before attendance validation.');

    // D. Enrollment revocation begins while attendance owns lifecycle locks.
    await resetFixture(observer);
    scanAcquired = deferred<void>();
    allowScanCommit = deferred<void>();
    const scanBeforeRevoke = writeAttendance(attendance, await captureBinding(observer), async () => {
      scanAcquired.resolve();
      await allowScanCommit.promise;
    });
    await scanAcquired.promise;
    const revokeWaiting = await beginMutation(mutator, async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
      await tx.$executeRaw`UPDATE public."BiometricEnrollment" SET "status" = 'REVOKED', "encryptedTemplate" = NULL, "revokedAt" = clock_timestamp() WHERE "cadetId" = ${CADet}`;
    });
    await waitUntilLockBlocked(observer, revokeWaiting.pid);
    allowScanCommit.resolve();
    await scanBeforeRevoke;
    await revokeWaiting.completed;
    assert.equal(await countAttendance(observer), 1);
    console.log('[PASS D] Attendance acquired the lifecycle lock first; enrollment revocation waited, then committed after the valid attendance commit.');

    // E. Withdrawal owns the lock; an overlapping scan waits and then rejects.
    await resetFixture(observer);
    const staleProofE = await captureBinding(observer);
    const withdrawalLocked = deferred<void>();
    const allowWithdrawalCommit = deferred<void>();
    const withdrawal = mutator.$transaction(async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
      withdrawalLocked.resolve();
      await allowWithdrawalCommit.promise;
      await tx.$executeRaw`UPDATE public."BiometricConsent" SET "revokedAt" = clock_timestamp() WHERE "subjectCadetId" = ${CADet}`;
      await tx.$executeRaw`UPDATE public."BiometricEnrollment" SET "status" = 'REVOKED', "encryptedTemplate" = NULL, "revokedAt" = clock_timestamp() WHERE "cadetId" = ${CADet}`;
    }, transactionOptions);
    await withdrawalLocked.promise;
    const consentRace = await beginMutation(attendance, async (tx) => {
      await lockBiometricSubjectLifecycle(tx, CADet);
    });
    await waitUntilLockBlocked(observer, consentRace.pid);
    allowWithdrawalCommit.resolve();
    await withdrawal;
    await assert.rejects(consentRace.completed, /40001|P2034/,
      'serializable scan that waited on revoked lifecycle rows must fail closed');
    assert.equal(await countAttendance(observer), 0);
    console.log('[PASS E] Overlapping consent withdrawal acquired the lock first; PostgreSQL blocked the scan, then rejected its stale serializable snapshot without writing attendance.');

    // F. Concurrent scans serialize on lifecycle locks; uniqueness still allows one record.
    await resetFixture(observer);
    const sharedProofF = await captureBinding(observer);
    const outcomesF = await Promise.allSettled([
      writeAttendance(attendance, sharedProofF),
      writeAttendance(mutator, sharedProofF),
    ]);
    assert.equal(outcomesF.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(await countAttendance(observer), 1);
    const countF = await observer.$queryRaw<Array<{ presentCount: number }>>`SELECT "presentCount" FROM public."TrainingSession" WHERE "id" = ${SESSION}`;
    assert.equal(countF[0].presentCount, 1);
    console.log('[PASS F] Two concurrent scans produced exactly one attendance row and one session counter increment.');

    // G. Session closure commits while a scan is before its final session CAS.
    await resetFixture(observer);
    scanAcquired = deferred<void>();
    allowScanCommit = deferred<void>();
    const scanBeforeClose = writeAttendance(attendance, await captureBinding(observer), async () => {
      scanAcquired.resolve();
      await allowScanCommit.promise;
    });
    await scanAcquired.promise;
    await observer.$executeRaw`UPDATE public."TrainingSession" SET "status" = 'CLOSED' WHERE "id" = ${SESSION}`;
    allowScanCommit.resolve();
    await assert.rejects(scanBeforeClose, /SESSION_OR_LEASE_STALE|P2034|40001/);
    assert.equal(await countAttendance(observer), 0);
    console.log('[PASS G] Session closure won before the attendance compare-and-set; the transaction rolled back its attendance insert.');

    // H. Lease expires while the scan transaction is held before the final CAS.
    await resetFixture(observer);
    await observer.$executeRaw`UPDATE public."TrainingSession" SET "operatorLockExpiresAt" = clock_timestamp() + interval '250 milliseconds' WHERE "id" = ${SESSION}`;
    scanAcquired = deferred<void>();
    allowScanCommit = deferred<void>();
    const scanBeforeExpiry = writeAttendance(attendance, await captureBinding(observer), async () => {
      scanAcquired.resolve();
      await allowScanCommit.promise;
    });
    await scanAcquired.promise;
    await new Promise((resolve) => setTimeout(resolve, 350));
    allowScanCommit.resolve();
    await assert.rejects(scanBeforeExpiry, /SESSION_OR_LEASE_STALE|P2034|40001/);
    assert.equal(await countAttendance(observer), 0);
    console.log('[PASS H] Lease expired during the in-flight transaction; final lease comparison rejected and rolled back attendance.');

    console.log('RESULT: 8 PostgreSQL concurrency scenarios passed; no failed or partial attendance writes.');
  } finally {
    if (schemaCreated) {
      for (const table of ['TrainingAttendance', 'TrainingSession', 'BiometricTemplate', 'BiometricEnrollment', 'BiometricConsent', 'User']) {
        await observer.$executeRawUnsafe(`DROP TABLE IF EXISTS public."${table}"`);
      }
    }
    await Promise.all([attendance.$disconnect(), mutator.$disconnect(), observer.$disconnect()]);
  }
}

void run().catch((error) => {
  // Intentionally omit arbitrary error serialization; it can contain driver SQL details.
  console.error(`PostgreSQL biometric concurrency integration failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
