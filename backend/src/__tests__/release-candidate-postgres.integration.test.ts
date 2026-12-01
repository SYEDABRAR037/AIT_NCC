import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import {
  recordBiometricConsent,
  withdrawBiometricConsentAndEnrollment,
} from '../controllers/biometricConsent.controller';
import {
  startAttendanceScanner,
  heartbeatAttendanceScanner,
  pauseAttendanceScanner,
  resumeAttendanceScanner,
  getSessionFullReport,
  correctAttendanceRecord,
  recoverSessionNotifications,
} from '../controllers/attendanceLifecycle.controller';
import {
  createAttendanceSession,
  endAttendanceSession,
  markAttendance,
} from '../controllers/attendance.controller';
import {
  claimDueNotificationJobs,
  confirmNotificationDelivery,
  notificationQueueWorker,
  queueAttendanceNotification,
} from '../services/attendanceNotification.service';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

const runId = process.env.NCC_ATTENDANCE_IT_RUN_ID || '';
const expectedDatabase = process.env.NCC_ATTENDANCE_IT_DATABASE_NAME || '';
const expectedRole = process.env.NCC_ATTENDANCE_IT_DATABASE_ROLE || '';
const runPrefix = runId.replace(/-/g, '');

async function createUser(
  role: string,
  label: string,
  platoonName: string,
  wingCategory: string | null = null
) {
  return prisma.user.create({
    data: {
      fullName: `RC ${label}`,
      regimentalNumber: `RC-${runPrefix.slice(0, 6)}-${label}`,
      collegeRollNumber: `RCROLL-${runPrefix.slice(0, 6)}-${label}`,
      email: `rc-${label.toLowerCase()}-${runPrefix}@attendance-test.invalid`,
      phone: '+919876543210',
      year: '2nd Year',
      branch: 'CSE',
      platoonName,
      wingCategory,
      passwordHash: 'synthetic-test-only-not-a-login-hash',
      role: role as any,
      status: 'ACTIVE',
      emailVerified: true,
    },
  });
}

async function run(): Promise<void> {
  assert.match(runId, /^[0-9a-f-]{36}$/i);
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverVersion: string }>>`
    SELECT current_database()::text AS "databaseName",
           current_user::text AS "roleName",
           version()::text AS "serverVersion"
  `;
  assert.strictEqual(identity.databaseName, expectedDatabase);
  assert.strictEqual(identity.roleName, expectedRole);
  assert.match(identity.serverVersion, /^PostgreSQL 17\./);

  // 1. Verify RLS & least-privilege grants applied on public biometric tables and app_private
  const rlsRows = await prisma.$queryRaw<Array<{ schemaName: string; tableName: string; rlsEnabled: boolean }>>`
    SELECT n.nspname::text AS "schemaName",
           c.relname::text AS "tableName",
           c.relrowsecurity AS "rlsEnabled"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE (n.nspname = 'public' AND c.relname IN ('BiometricConsent', 'BiometricEnrollment', 'BiometricVerificationAttempt', 'AttendanceCorrectionLog'))
       OR (n.nspname = 'app_private' AND c.relname IN (
         'biometric_challenge_policy',
         'biometric_challenge_global_quota',
         'biometric_challenge_subject_quota',
         'biometric_verification_challenge',
         'biometric_challenge_integrity_gate',
         'biometric_challenge_integrity_event'
       ))
  `;
  assert.strictEqual(rlsRows.length, 10, 'All 4 public + 6 app_private tables must exist');
  assert.ok(rlsRows.every((r) => r.rlsEnabled), 'RLS must be enabled on all 10 biometric/audit tables');

  const privRows = await prisma.$queryRaw<Array<{
    anonConsent: boolean;
    authConsent: boolean;
    runtimeConsentSelect: boolean;
    runtimeAppPrivateUsage: boolean;
  }>>`
    SELECT
      has_table_privilege('anon', '"public"."BiometricConsent"', 'SELECT') AS "anonConsent",
      has_table_privilege('authenticated', '"public"."BiometricConsent"', 'SELECT') AS "authConsent",
      has_table_privilege('ncc_app_runtime', '"public"."BiometricConsent"', 'SELECT,INSERT,UPDATE,DELETE') AS "runtimeConsentSelect",
      has_schema_privilege('ncc_app_runtime', 'app_private', 'USAGE') AS "runtimeAppPrivateUsage"
  `;
  assert.strictEqual(privRows[0].anonConsent, false);
  assert.strictEqual(privRows[0].authConsent, false);
  assert.strictEqual(privRows[0].runtimeConsentSelect, true);
  assert.strictEqual(privRows[0].runtimeAppPrivateUsage, false);
  console.log('[PASS] PG17 Check 1: RLS enabled across 4 public + 6 app_private tables and least-privilege grants verified');

  // 2. Verify existing User rows retain NULL wingCategory (no misclassification backfill)
  const suffix = runPrefix.slice(0, 8);
  const platoon = await prisma.platoon.create({ data: { name: `RC-Platoon-${suffix}` } });
  const admin = await createUser('ADMIN_ANO', 'Admin', platoon.name, null);
  const senior1 = await createUser('PLATOON_SENIOR', 'SeniorOne', platoon.name, null);
  const senior2 = await createUser('PLATOON_SENIOR', 'SeniorTwo', platoon.name, null);
  await prisma.platoonSeniorAssignment.createMany({
    data: [
      { platoonSeniorId: senior1.id, platoonId: platoon.id },
      { platoonSeniorId: senior2.id, platoonId: platoon.id },
    ],
  });

  const cadetUnassigned = await createUser('CADET', 'CadetUnassigned', platoon.name, null);
  const cadetHis = await createUser('CADET', 'CadetHis', platoon.name, 'HIS_SWS');
  const cadetHer = await createUser('CADET', 'CadetHer', platoon.name, 'HER_SWS');
  assert.strictEqual(cadetUnassigned.wingCategory, null);

  // 3. Partial unique active consent index under real PG17 concurrency
  const { BIOMETRIC_CONSENT_POLICY_HASH, BIOMETRIC_CONSENT_POLICY_VERSION } = await import(
    '../controllers/biometricConsent.controller'
  );
  const grantPayload = {
    policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION,
    policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
  };
  const cadetActor = { id: cadetUnassigned.id, role: 'CADET', fullName: cadetUnassigned.fullName };

  const [c1, c2] = [response(), response()];
  await Promise.all([
    recordBiometricConsent({ user: cadetActor, body: grantPayload } as any, c1 as any),
    recordBiometricConsent({ user: cadetActor, body: grantPayload } as any, c2 as any),
  ]);
  const statuses = [c1.statusCode, c2.statusCode].sort();
  assert.deepStrictEqual(statuses, [201, 409], 'Concurrent active biometric consent must yield one 201 and one 409');

  const revokeRes = response();
  await withdrawBiometricConsentAndEnrollment({ user: cadetActor, body: { reason: 'Testing re-grant after revoke' } } as any, revokeRes as any);
  assert.strictEqual(revokeRes.statusCode, 200);

  const regrantRes = response();
  await recordBiometricConsent({ user: cadetActor, body: grantPayload } as any, regrantRes as any);
  assert.strictEqual(regrantRes.statusCode, 201, 'Re-consent succeeds once prior grant has revokedAt set');
  console.log('[PASS] PG17 Check 2: Partial unique active consent index arbitrates concurrency and allows re-grant after revocation');

  // 4. Multi-operator scanner lease lock, heartbeat, pause/mark 409, MANUAL_PRESENT parity, & report
  const createRes = response();
  await createAttendanceSession({
    user: { id: senior1.id, role: 'PLATOON_SENIOR', fullName: senior1.fullName, platoonName: platoon.name },
    body: {
      activity: 'PG17 Lifecycle Test',
      title: 'PG17 Session',
      date: '2026-12-01',
      targetPlatoon: platoon.name,
    },
  } as any, createRes as any);
  assert.strictEqual(createRes.statusCode, 201);
  const sessionId = createRes.body.session.id as string;

  const senior1Actor = { id: senior1.id, role: 'PLATOON_SENIOR', fullName: senior1.fullName };
  const senior2Actor = { id: senior2.id, role: 'PLATOON_SENIOR', fullName: senior2.fullName };

  const startRes1 = response();
  await startAttendanceScanner({ params: { sessionId }, user: senior1Actor, body: {} } as any, startRes1 as any);
  assert.strictEqual(startRes1.statusCode, 200);
  const leaseToken1 = startRes1.body.operatorLock?.leaseToken as string;
  assert.ok(leaseToken1, 'startAttendanceScanner issues operatorLock.leaseToken');

  const startRes2 = response();
  await startAttendanceScanner({ params: { sessionId }, user: senior2Actor, body: {} } as any, startRes2 as any);
  assert.strictEqual(startRes2.statusCode, 409, 'Competing operator is blocked while active lease is valid');

  const badHeartbeat = response();
  await heartbeatAttendanceScanner({ params: { sessionId }, user: senior1Actor, body: { leaseToken: '00000000-0000-4000-8000-000000000000' } } as any, badHeartbeat as any);
  assert.strictEqual(badHeartbeat.statusCode, 409);

  const goodHeartbeat = response();
  await heartbeatAttendanceScanner({ params: { sessionId }, user: senior1Actor, body: { leaseToken: leaseToken1 } } as any, goodHeartbeat as any);
  assert.strictEqual(goodHeartbeat.statusCode, 200);

  const pauseRes = response();
  await pauseAttendanceScanner({ params: { sessionId }, user: senior1Actor, body: {} } as any, pauseRes as any);
  assert.strictEqual(pauseRes.statusCode, 200);

  const pausedMarkRes = response();
  await markAttendance({ params: { sessionId }, user: senior1Actor, body: { cadetId: cadetHis.id, status: 'PRESENT' } } as any, pausedMarkRes as any);
  assert.strictEqual(pausedMarkRes.statusCode, 409, 'PAUSED session must reject markAttendance');

  const resumeRes = response();
  await resumeAttendanceScanner({ params: { sessionId }, user: senior2Actor, body: {} } as any, resumeRes as any);
  assert.strictEqual(resumeRes.statusCode, 200);

  const corrRes = response();
  await correctAttendanceRecord({
    params: { sessionId },
    user: { id: admin.id, role: 'ADMIN_ANO', fullName: admin.fullName },
    body: { cadetId: cadetHis.id, status: 'MANUAL_PRESENT', reason: 'Verified on ground parade sheet' },
  } as any, corrRes as any);
  assert.strictEqual(corrRes.statusCode, 200);

  const endRes = response();
  await endAttendanceSession({
    params: { sessionId },
    user: { id: admin.id, role: 'ADMIN_ANO', fullName: admin.fullName },
  } as any, endRes as any);
  assert.strictEqual(endRes.statusCode, 200);
  assert.strictEqual(endRes.body.summary.present, 1, 'MANUAL_PRESENT must count toward present on session closure');
  assert.strictEqual(endRes.body.summary.absent, 2);

  // Idempotent repeat close
  const repeatEnd = response();
  await endAttendanceSession({
    params: { sessionId },
    user: { id: admin.id, role: 'ADMIN_ANO', fullName: admin.fullName },
  } as any, repeatEnd as any);
  assert.strictEqual(repeatEnd.statusCode, 200);
  assert.strictEqual(repeatEnd.body.idempotent, true);

  const reportRes = response();
  await getSessionFullReport({
    params: { sessionId },
    user: { id: admin.id, role: 'ADMIN_ANO', fullName: admin.fullName },
  } as any, reportRes as any);
  assert.strictEqual(reportRes.statusCode, 200);
  assert.strictEqual(reportRes.body.hisSws.present, 1);
  assert.strictEqual(reportRes.body.herSws.absent, 1);
  assert.strictEqual(reportRes.body.unassigned.absent, 1);
  console.log('[PASS] PG17 Check 3: Multi-operator lease lock, heartbeat fencing, pause reject, MANUAL_PRESENT parity, idempotent close & report');

  // 5. Real PG17 durable FOR UPDATE SKIP LOCKED queue claims, expired-lease recovery, stale lease fence, SENT -> DELIVERED, & manual recovery
  // Clean existing notifications from closure so our queue test controls exact rows
  await prisma.attendanceNotification.deleteMany({ where: { sessionId } });

  const n1 = await queueAttendanceNotification({
    sessionId,
    cadetId: cadetHis.id,
    eventType: 'ATTENDANCE_MARKED_PRESENT',
    cadetName: cadetHis.fullName,
    rawPhone: '+919876543210',
    activityName: 'PG17 Drill',
    dateStr: '2026-12-01',
    timeStr: '06:00',
  }, 'SMS', { enqueue: false });

  const n2 = await queueAttendanceNotification({
    sessionId,
    cadetId: cadetHer.id,
    eventType: 'ATTENDANCE_MARKED_ABSENT',
    cadetName: cadetHer.fullName,
    rawPhone: '+919876543211',
    activityName: 'PG17 Drill',
    dateStr: '2026-12-01',
    timeStr: '06:00',
  }, 'WHATSAPP', { enqueue: false });

  assert.strictEqual(n1.status, 'QUEUED');
  assert.strictEqual(n2.status, 'QUEUED');

  // Two competing workers claim 1 job each concurrently using SKIP LOCKED
  const [claimA, claimB] = await Promise.all([
    claimDueNotificationJobs(prisma, { sessionId, limit: 1, leaseDurationMs: 60_000 }),
    claimDueNotificationJobs(prisma, { sessionId, limit: 1, leaseDurationMs: 60_000 }),
  ]);
  assert.strictEqual(claimA.length, 1);
  assert.strictEqual(claimB.length, 1);
  assert.notStrictEqual(claimA[0].id, claimB[0].id, 'FOR UPDATE SKIP LOCKED must guarantee disjoint concurrent claims');
  assert.notStrictEqual(claimA[0].leaseToken, claimB[0].leaseToken);

  // Simulate worker A dying and lease expiring -> Worker C reclaims A's expired lease
  await prisma.attendanceNotification.update({
    where: { id: claimA[0].id },
    data: { leaseExpiresAt: new Date(Date.now() - 10_000) },
  });
  const reclaimA = await claimDueNotificationJobs(prisma, { sessionId, limit: 1, leaseDurationMs: 60_000 });
  assert.strictEqual(reclaimA.length, 1);
  assert.strictEqual(reclaimA[0].id, claimA[0].id);
  assert.notStrictEqual(reclaimA[0].leaseToken, claimA[0].leaseToken, 'Reclaimed expired lease must get a fresh leaseToken');

  // Worker A (stale) tries to apply outcome with old leaseToken -> rejected cleanly
  const staleRes = await notificationQueueWorker.processClaimedJob(claimA[0], {
    db: prisma,
    dispatcher: async () => ({ success: true, providerMessageId: 'STALE-IGNORED' }),
  });
  assert.strictEqual(staleRes.applied, false);

  // Worker C succeeds with reclaimed leaseToken -> SENT -> confirmNotificationDelivery -> DELIVERED
  const freshRes = await notificationQueueWorker.processClaimedJob(reclaimA[0], {
    db: prisma,
    dispatcher: async () => ({ success: true, providerMessageId: 'PG17-DELIVERY-1' }),
  });
  assert.strictEqual(freshRes.applied, true);
  assert.strictEqual(freshRes.status, 'SENT');

  const delivered = await confirmNotificationDelivery({ db: prisma, providerMessageId: 'PG17-DELIVERY-1' });
  assert.strictEqual(delivered.updated, 1);
  const rowA = await prisma.attendanceNotification.findUnique({ where: { id: claimA[0].id } });
  assert.strictEqual(rowA?.status, 'DELIVERED');

  // Exhaust retries on claimB -> FAILED, then recover via endpoint -> QUEUED
  await notificationQueueWorker.processClaimedJob(claimB[0], {
    db: prisma,
    maxRetries: 0,
    dispatcher: async () => ({ success: false, error: 'Simulated 503 failure' }),
  });
  const failedRow = await prisma.attendanceNotification.findUnique({ where: { id: claimB[0].id } });
  assert.strictEqual(failedRow?.status, 'FAILED');

  const recoverRes = response();
  await recoverSessionNotifications({
    params: { sessionId },
    user: { id: admin.id, role: 'ADMIN_ANO', fullName: admin.fullName },
    body: {},
  } as any, recoverRes as any);
  assert.strictEqual(recoverRes.statusCode, 200);
  assert.strictEqual(recoverRes.body.recoveredCount, 1);
  const requeuedRow = await prisma.attendanceNotification.findUnique({ where: { id: claimB[0].id } });
  assert.strictEqual(requeuedRow?.status, 'QUEUED');

  console.log('[PASS] PG17 Check 4: Real PostgreSQL 17 FOR UPDATE SKIP LOCKED claims, expired lease recovery, stale lease fencing, SENT->DELIVERED, & recovery endpoint');
}

run()
  .catch((error) => {
    console.error('PG17 Release Candidate verification failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
