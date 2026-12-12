import './test-isolation-guard';
import assert from 'assert';
import { prisma } from '../db';
import { isValidFaceDescriptor } from '../utils/biometricDescriptor';
import * as attendanceNotificationService from '../services/attendanceNotification.service';
import {
  issueVerificationChallenge as issueVerificationChallengeHandler,
  verifyFaceAttendance as verifyFaceAttendanceHandler,
  enrollBiometricTemplate,
  getBiometricEnrollmentRoster,
  getEligibleBiometrics,
  getSessionEligibleCadets,
  markAttendance,
  revokeBiometricConsent,
} from '../controllers/attendance.controller';

// Controller unit tests model the authenticated middleware's durable session context.
const issueVerificationChallenge = (req: any, res: any) => issueVerificationChallengeHandler({
  ...req,
  authSessionId: req.authSessionId || `auth-session-${req.user?.id || 'fixture'}`,
}, res);
const verifyFaceAttendance = (req: any, res: any) => verifyFaceAttendanceHandler({
  ...req,
  authSessionId: req.authSessionId || `auth-session-${req.user?.id || 'fixture'}`,
}, res);

// ============================================================================
// NCC BIOMETRIC ATTENDANCE SECURITY TEST SUITE (PHASE 2 HARDENING)
//
// Structured into two distinct testing categories:
// PART A: Unit Tests (Isolated Contract, Input Validation & Role Policy)
// PART B: Integration & Concurrency Tests (Challenge Lifecycles & Race Conditions)
// ============================================================================

async function runTestSuite() {
  console.log('===============================================================');
  console.log('  NCC BIOMETRIC SECURITY & INTEGRITY TEST SUITE (PHASE 2)');
  console.log('===============================================================\n');

  let passed = 0;
  let failed = 0;


  function recordResult(testName: string, success: boolean, details?: string) {
    if (success) {
      console.log(`[PASS] ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ${testName}: ${details}`);
      failed++;
    }
  }

  function createMockRes() {
    return {
      statusCode: 200,
      body: null as any,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(data: any) {
        this.body = data;
        return this;
      },
    };
  }

  const sampleActiveCadet = {
    id: 'cadet-man-1',
    fullName: 'Cadet Manual Test',
    role: 'CADET',
    status: 'ACTIVE',
    regimentalNumber: 'MH24SDA100001',
    collegeRollNumber: 'TEST-ROLL-01',
    platoonName: 'Alpha',
  };

  recordResult('128-value biometric descriptor validation rejects wrong lengths, non-finite, and zero vectors',
    isValidFaceDescriptor(new Array(128).fill(0.01))
      && !isValidFaceDescriptor(new Array(127).fill(0.01))
      && !isValidFaceDescriptor(new Array(129).fill(0.01))
      && !isValidFaceDescriptor([...new Array(127).fill(0.01), Number.NaN])
      && !isValidFaceDescriptor(new Array(128).fill(0)));

  // Preserve and mock notification service boundary
  const originalTriggerPresent = attendanceNotificationService.triggerPresentAttendanceNotifications;
  const originalTriggerAbsent = attendanceNotificationService.triggerAbsentAttendanceNotifications;
  const originalQueueNotification = (attendanceNotificationService as any).queueAttendanceNotification;

  (attendanceNotificationService as any).triggerPresentAttendanceNotifications = async () => ({
    smsQueued: true,
    whatsappQueued: true,
  });
  (attendanceNotificationService as any).triggerAbsentAttendanceNotifications = async () => ({
    smsQueued: true,
    whatsappQueued: true,
  });
  if (originalQueueNotification) {
    (attendanceNotificationService as any).queueAttendanceNotification = async () => ({
      success: true,
      status: 'QUEUED',
    });
  }

  // Preserve original Prisma methods
  const originalSessionFindUnique = prisma.trainingSession.findUnique;
  const originalSessionFindFirst = prisma.trainingSession.findFirst;
  const originalUserFindMany = prisma.user.findMany;
  const originalUserFindFirst = prisma.user.findFirst;
  const originalBiometricFindMany = prisma.biometricTemplate.findMany;
  const originalLeaveFindFirst = prisma.leave.findFirst;
  const originalAttendanceFindUnique = prisma.trainingAttendance.findUnique;
  const originalSeniorAssignmentFindMany = prisma.seniorAssignment.findMany;
  const originalAuditLogCreate = prisma.auditLog.create;
  const originalAttendanceNotificationCreate = (prisma as any).attendanceNotification?.create;
  // Route scoped session lookup through the mutable in-memory findUnique mock
  // so existing manual attendance cases exercise the same fixture data.
  (prisma.trainingSession as any).findFirst = async (args: any) =>
    (prisma.trainingSession as any).findUnique(args);

  // Global write mocks: ensure no real database write can escape in any test
  const auditLogsRecorded: any[] = [];
  (prisma.auditLog as any).create = async (args: any) => {
    auditLogsRecorded.push(args);
    return {
      id: `mock-audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      actorId: args?.data?.actorId || 'mock-actor',
      action: args?.data?.action || 'MANUAL_ATTENDANCE_OVERRIDE',
      targetId: args?.data?.targetId || 'mock-target',
      details: args?.data?.details || '{}',
      createdAt: new Date(),
    };
  };

  if ((prisma as any).attendanceNotification) {
    (prisma as any).attendanceNotification.create = async (args: any) => ({
      id: `mock-notif-${Date.now()}`,
      ...(args?.data || {}),
      createdAt: new Date(),
    });
  }

  // Default in-memory mocks for read models used during authentication/scope checks
  (prisma.seniorAssignment as any).findMany = async () => [];
  (prisma.biometricTemplate as any).findMany = async () => [];
  (prisma.user as any).findFirst = async ({ where }: any) =>
    where?.id === sampleActiveCadet.id ? sampleActiveCadet : null;

  const originalTransaction = prisma.$transaction;
  (prisma as any).$transaction = async (callback: any) => callback({
    trainingAttendance: {
      upsert: async ({ create, update }: any) => ({
        id: 'mock-manual-attendance',
        ...create,
        ...update,
        cadet: sampleActiveCadet,
      }),
      count: async () => 1,
      findUnique: async (args: any) => (prisma.trainingAttendance as any).findUnique(args),
    },
    trainingSession: {
      findFirst: async ({ where }: any) => (prisma.trainingSession as any).findUnique({ where: { id: where.id } }),
      findUnique: async ({ where }: any) => (prisma.trainingSession as any).findUnique({ where }),
      update: async () => ({ id: 'mock-session' }),
      updateMany: async () => ({ count: 1 }),
    },
    user: { findFirst: async (args: any) => (prisma.user as any).findFirst(args) },
    leave: { findFirst: async (args: any) => (prisma.leave as any).findFirst(args) },
    auditLog: { create: async () => ({ id: 'mock-audit' }) },
  });

  console.log('---------------------------------------------------------------');
  console.log('  PART A: LEGACY BIOMETRIC API DENIAL CONTRACTS');
  console.log('---------------------------------------------------------------\n');

  const priorEnable = process.env.ENABLE_BIOMETRIC_ATTENDANCE;
  const priorProvider = process.env.BIOMETRIC_PROVIDER;
  const originalControllerSessionLookup = prisma.trainingSession.findUnique;
  const originalControllerUserLookup = prisma.user.findUnique;
  let unexpectedDatabaseReads = 0;
  (prisma.trainingSession as any).findUnique = async () => { unexpectedDatabaseReads += 1; throw new Error('unexpected biometric database access'); };
  (prisma.user as any).findUnique = async () => { unexpectedDatabaseReads += 1; throw new Error('unexpected biometric database access'); };
  try {
    for (const enabled of ['true', 'false']) {
      process.env.ENABLE_BIOMETRIC_ATTENDANCE = enabled;
      process.env.BIOMETRIC_PROVIDER = 'mock';
      const requestFor = (role: string) => ({
        params: { sessionId: 'synthetic-session' },
        user: { id: 'synthetic-staff', role, fullName: 'Synthetic Staff' },
        body: { descriptor: new Array(128).fill(0.01), qualityScore: 1, biometricConsent: true, livenessVerified: true, challengeToken: 'fixture-token' },
      });
      const authorizedUnavailableHandlers = [
        [issueVerificationChallenge, 'PLATOON_SENIOR'],
        [verifyFaceAttendance, 'PLATOON_SENIOR'],
        [getBiometricEnrollmentRoster, 'ADMIN_ANO'],
        [getEligibleBiometrics, 'PLATOON_SENIOR'],
      ] as const;
      for (const [handler, role] of authorizedUnavailableHandlers) {
        const response = createMockRes();
        await handler(requestFor(role) as any, response as any);
        assert.strictEqual(response.statusCode, 503);
        assert.strictEqual(response.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
      }
      const enrollmentResponse = createMockRes();
      await enrollBiometricTemplate(requestFor('ADMIN_ANO') as any, enrollmentResponse as any);
      assert.strictEqual(enrollmentResponse.statusCode, 503);
      assert.strictEqual(enrollmentResponse.body.code, 'BIOMETRIC_ENROLLMENT_DISABLED');

      for (const role of ['CADET', 'DRILL_INSTRUCTOR', 'ADMIN_ANO']) {
        for (const handler of [issueVerificationChallenge, verifyFaceAttendance, getEligibleBiometrics]) {
          const response = createMockRes();
          await handler(requestFor(role) as any, response as any);
          assert.strictEqual(response.statusCode, 403, `${role} must be rejected by scanner controller role checks`);
        }
      }
    }
    assert.strictEqual(unexpectedDatabaseReads, 0, 'legacy biometric controllers stop before database reads');
    recordResult('Legacy challenge, verification, enrollment and roster controllers cannot be enabled by environment flags', true);
  } catch (error: any) {
    recordResult('Legacy biometric controllers fail closed independently of environment flags', false, error.message);
  } finally {
    (prisma.trainingSession as any).findUnique = originalControllerSessionLookup;
    (prisma.user as any).findUnique = originalControllerUserLookup;
    if (priorEnable === undefined) delete process.env.ENABLE_BIOMETRIC_ATTENDANCE;
    else process.env.ENABLE_BIOMETRIC_ATTENDANCE = priorEnable;
    if (priorProvider === undefined) delete process.env.BIOMETRIC_PROVIDER;
    else process.env.BIOMETRIC_PROVIDER = priorProvider;
  }

  try {
    const unauthenticated = createMockRes();
    await enrollBiometricTemplate({ body: {} } as any, unauthenticated as any);
    assert.strictEqual(unauthenticated.statusCode, 401);
    const wrongRole = createMockRes();
    await enrollBiometricTemplate({ user: { id: 'synthetic-cadet', role: 'CADET' }, body: {} } as any, wrongRole as any);
    assert.strictEqual(wrongRole.statusCode, 403);
    recordResult('Authentication and role checks remain enforced before unavailable-provider response', true);
  } catch (error: any) {
    recordResult('Authentication and role checks remain enforced', false, error.message);
  }

  console.log('---------------------------------------------------------------');
  console.log('  PART B: MANUAL ATTENDANCE INTEGRITY TESTS (PHASE 3)');
  console.log('---------------------------------------------------------------\n');

  // Manual Test 19: markAttendance on CLOSED session returns 400 SESSION_CLOSED
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-closed',
      status: 'CLOSED',
      date: new Date(),
    });

    const req: any = {
      params: { sessionId: 'session-man-closed' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT', correctionReason: 'Verified against signed attendance register.' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.code, 'SESSION_CLOSED');
    recordResult('Manual Test 19: markAttendance rejects closed session with 400 SESSION_CLOSED', true);
  } catch (err: any) {
    recordResult('Manual Test 19: Closed session rejection', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 20: markAttendance with status PRESENT on approved leave returns 400 APPROVED_LEAVE
  // --------------------------------------------------------------------------
  try {
    const sessionDate = new Date();
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: sessionDate,
    });

    (prisma.leave as any).findFirst = async () => ({
      id: 'leave-man-1',
      cadetId: 'cadet-man-1',
      status: 'APPROVED',
      reason: 'Sanctioned Medical Leave',
    });

    (prisma.trainingAttendance as any).findUnique = async () => null;

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT', correctionReason: 'Verified against signed attendance register.' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.code, 'APPROVED_LEAVE');
    recordResult('Manual Test 20: markAttendance PRESENT blocked by approved leave (400 APPROVED_LEAVE)', true);
  } catch (err: any) {
    recordResult('Manual Test 20: Approved leave conflict for PRESENT', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 21: markAttendance with status EXCUSED on approved leave permitted (200)
  // --------------------------------------------------------------------------
  try {
    const sessionDate = new Date();
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: sessionDate,
    });

    (prisma.leave as any).findFirst = async () => ({
      id: 'leave-man-1',
      cadetId: 'cadet-man-1',
      status: 'APPROVED',
      reason: 'Sanctioned Medical Leave',
    });

    (prisma.trainingAttendance as any).findUnique = async () => null;

    (prisma.trainingAttendance as any).findUnique = async () => null;

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'EXCUSED' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.record.status, 'EXCUSED');
    recordResult('Manual Test 21: markAttendance EXCUSED permitted for cadet on approved leave', true);
  } catch (err: any) {
    recordResult('Manual Test 21: EXCUSED permitted for approved leave', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 22: Duplicate PRESENT submission returns 409 ALREADY_MARKED
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: new Date(),
    });

    (prisma.leave as any).findFirst = async () => null;

    (prisma.trainingAttendance as any).findUnique = async () => ({
      sessionId: 'session-man-active',
      cadetId: 'cadet-man-1',
      status: 'PRESENT',
      createdAt: new Date(),
    });

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT', correctionReason: 'Verified against signed attendance register.' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(res.body.code, 'ALREADY_MARKED');
    assert.strictEqual(res.body.duplicate, true);
    recordResult('Manual Test 22: Duplicate PRESENT submission rejected with 409 ALREADY_MARKED', true);
  } catch (err: any) {
    recordResult('Manual Test 22: Duplicate PRESENT rejection', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 23: Legitimate status correction from ABSENT to PRESENT succeeds (200)
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: new Date(),
    });

    (prisma.leave as any).findFirst = async () => null;

    (prisma.trainingAttendance as any).findUnique = async () => ({
      sessionId: 'session-man-active',
      cadetId: 'cadet-man-1',
      status: 'ABSENT',
      createdAt: new Date(),
    });

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT', correctionReason: 'Verified against signed attendance register.' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.record.status, 'PRESENT');
    recordResult('Manual Test 23: Status correction from ABSENT to PRESENT permitted (200)', true);
  } catch (err: any) {
    recordResult('Manual Test 23: Status correction ABSENT to PRESENT', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 24: Legitimate status correction from PRESENT to ABSENT succeeds (200)
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: new Date(),
    });

    (prisma.leave as any).findFirst = async () => null;

    (prisma.trainingAttendance as any).findUnique = async () => ({
      sessionId: 'session-man-active',
      cadetId: 'cadet-man-1',
      status: 'PRESENT',
      createdAt: new Date(),
    });

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'ABSENT', correctionReason: 'Instructor corrected the mistaken mark.' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    recordResult('Manual Test 24: Status correction from PRESENT to ABSENT permitted (200)', true);
  } catch (err: any) {
    recordResult('Manual Test 24: Status correction PRESENT to ABSENT', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 24b: Corrections without a reason are rejected before writes
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({ id: 'session-man-active', status: 'ACTIVE', date: new Date() });
    (prisma.leave as any).findFirst = async () => null;
    (prisma.trainingAttendance as any).findUnique = async () => ({ status: 'ABSENT', createdAt: new Date() });
    let writes = 0;
    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
    };
    const res = createMockRes();
    const previousTransaction = prisma.$transaction;
    (prisma as any).$transaction = async (callback: any) => callback({
      trainingSession: {
        updateMany: async () => ({ count: 1 }),
        findFirst: async () => ({ id: 'session-man-active', status: 'ACTIVE', date: new Date() }),
        updateManyCounter: async () => ({ count: 1 }),
      },
      user: { findFirst: async () => sampleActiveCadet },
      leave: { findFirst: async () => null },
      trainingAttendance: {
        findUnique: async () => ({ status: 'ABSENT' }),
        upsert: async () => { writes += 1; throw new Error('unexpected write'); },
      },
      auditLog: { create: async () => { writes += 1; } },
    });
    try {
      await markAttendance(req, res as any);
    } finally {
      (prisma as any).$transaction = previousTransaction;
    }
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.code, 'CORRECTION_REASON_REQUIRED');
    assert.strictEqual(writes, 0);
    recordResult('Manual Test 24b: Status correction without a reason is rejected before writes (400)', true);
  } catch (err: any) {
    recordResult('Manual Test 24b: Reason required for corrections', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 25: Senior cadet mentor squad scope authorization enforcement
  // --------------------------------------------------------------------------
  const originalScopeUserFindMany = prisma.user.findMany;
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-active',
      status: 'ACTIVE',
      date: new Date(),
    });

    (prisma.seniorAssignment as any).findMany = async () => [
      { cadetId: 'cadet-assigned-only' },
    ];
    (prisma.user as any).findMany = async ({ select }: any) => select?.platoonName ? [{ platoonName: 'Alpha' }] : [];

    const req: any = {
      params: { sessionId: 'session-man-active' },
      user: { id: 'senior-mentor-1', role: 'SENIOR', fullName: 'Senior Mentor' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.code, 'NOT_ELIGIBLE');
    recordResult('Manual Test 25: Senior mentor squad scope authorization enforced (403 NOT_ELIGIBLE)', true);
  } catch (err: any) {
    recordResult('Manual Test 25: Senior squad scope authorization', false, err.message);
  }
  (prisma.user as any).findMany = originalScopeUserFindMany;

  // --------------------------------------------------------------------------
  // Manual Test 26: Concurrent manual PRESENT submissions with Promise.all
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-concurrent-man',
      status: 'ACTIVE',
      date: new Date(),
    });
    (prisma.leave as any).findFirst = async () => null;

    // Simulate the session-row claim used by the database transaction. One
    // request acquires the ACTIVE row; the concurrent request loses the claim.
    let markedPresent = false;
    let sessionClaimed = false;
    (prisma.trainingAttendance as any).findUnique = async () => {
      if (markedPresent) {
        return {
          sessionId: 'session-concurrent-man',
          cadetId: 'cadet-man-1',
          status: 'PRESENT',
          createdAt: new Date(),
        };
      }
      return null;
    };

    (prisma.$transaction as any) = async (cb: any) => {
      const txMock = {
        trainingAttendance: {
          upsert: async () => {
            markedPresent = true;
            return ({
            id: 'attendance-rec-concurrent',
            sessionId: 'session-concurrent-man',
            cadetId: 'cadet-man-1',
            status: 'PRESENT',
            verificationMethod: 'MANUAL_AUDITED',
            verificationStatus: 'VERIFIED',
            cadet: sampleActiveCadet,
            createdAt: new Date(),
            });
          },
          count: async () => 1,
          findUnique: async () => markedPresent ? { status: 'PRESENT' } : null,
        },
        trainingSession: {
          findFirst: async () => ({ id: 'session-concurrent-man', status: 'ACTIVE', date: new Date(), targetPlatoon: 'Alpha' }),
          update: async () => ({ id: 'session-concurrent-man', presentCount: 1 }),
          updateMany: async ({ data }: any) => {
            if (data.status === 'ACTIVE') {
              if (sessionClaimed) return { count: 0 };
              sessionClaimed = true;
            }
            return { count: 1 };
          },
        },
        user: { findFirst: async () => sampleActiveCadet },
        leave: { findFirst: async () => null },
        auditLog: { create: async () => ({ id: 'mock-audit-concurrent' }) },
      };
      return cb(txMock);
    };

    const call1 = async () => {
      const res = createMockRes();
      await markAttendance(
        {
          params: { sessionId: 'session-concurrent-man' },
          user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
          body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
        } as any,
        res as any
      );
      return res;
    };

    const call2 = async () => {
      const res = createMockRes();
      await markAttendance(
        {
          params: { sessionId: 'session-concurrent-man' },
          user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
          body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
        } as any,
        res as any
      );
      return res;
    };

    const [res1, res2] = await Promise.all([call1(), call2()]);
    const codes = [res1.statusCode, res2.statusCode].sort();
    assert.strictEqual(codes[0], 200);
    assert.strictEqual(codes[1], 409);
    recordResult('Manual Test 26: Concurrent manual PRESENT requests safely handled (one 200, one 409)', true);
  } catch (err: any) {
    recordResult('Manual Test 26: Concurrent manual requests', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 27: Rejected requests cause zero side effects (no audit logs created)
  // --------------------------------------------------------------------------
  try {
    let auditLogCreated = false;
    (prisma.auditLog as any).create = async () => {
      auditLogCreated = true;
    };

    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-man-closed',
      status: 'CLOSED',
      date: new Date(),
    });

    const req: any = {
      params: { sessionId: 'session-man-closed' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
    };
    const res = createMockRes();
    await markAttendance(req, res as any);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(auditLogCreated, false, 'Audit log must not be created on rejected request');
    recordResult('Manual Test 27: Rejected requests cause zero side effects or audit entries', true);
  } catch (err: any) {
    recordResult('Manual Test 27: Side effect safety', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Manual Test 27b: Required audit failure rolls back the attendance write
  // --------------------------------------------------------------------------
  try {
    (prisma.trainingSession as any).findUnique = async () => ({
      id: 'session-audit-failure', status: 'ACTIVE', date: new Date(), expectedCount: 1,
      title: 'Synthetic audit test', activity: 'Test', targetPlatoon: 'Alpha',
    });
    (prisma.user as any).findFirst = async () => sampleActiveCadet;
    (prisma.leave as any).findFirst = async () => null;
    (prisma.trainingAttendance as any).findUnique = async () => null;
    let committed = false;
    (prisma.$transaction as any) = async (cb: any) => {
      let stagedAttendance = false;
      const txMock = {
        trainingAttendance: {
          upsert: async () => { stagedAttendance = true; return { id: 'attendance-audit-failure', cadet: sampleActiveCadet }; },
          count: async () => 1,
          findUnique: async () => null,
        },
        trainingSession: {
          findFirst: async () => ({ id: 'session-audit-failure', status: 'ACTIVE', date: new Date(), targetPlatoon: 'Alpha' }),
          update: async () => ({ id: 'session-audit-failure', presentCount: 1 }),
          updateMany: async () => ({ count: 1 }),
        },
        user: { findFirst: async () => sampleActiveCadet },
        leave: { findFirst: async () => null },
        auditLog: { create: async () => { throw new Error('Synthetic audit sink failure'); } },
      };
      try {
        const result = await cb(txMock);
        committed = stagedAttendance;
        return result;
      } catch (error) {
        stagedAttendance = false;
        throw error;
      }
    };
    const res = createMockRes();
    await markAttendance({
      params: { sessionId: 'session-audit-failure' },
      user: { id: 'officer-1', role: 'ADMIN_ANO', fullName: 'Capt ANO' },
      body: { cadetId: 'cadet-man-1', status: 'PRESENT' },
    } as any, res as any);
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(committed, false, 'attendance write must not commit when required audit write fails');
    recordResult('Manual Test 27b: Audit failure fails the request and rolls back attendance transaction', true);
  } catch (err: any) {
    recordResult('Manual Test 27b: Audit failure rollback', false, err.message);
  }

  // --------------------------------------------------------------------------
  // Security Tests 28-29: Own-consent deletion and cross-account denial
  // --------------------------------------------------------------------------
  try {
    let deletedCadetId = '';
    let revocationAuditAction = '';
    let revokedConsentCadetId = '';
    let revokedEnrollmentCadetId = '';
    (prisma.$transaction as any) = async (cb: any) => cb({
      $queryRaw: async (query: any) => query.sql.includes('public."User"') ? [{ id: 'cadet-self' }] : [],
      biometricConsent: { updateMany: async ({ where }: any) => { revokedConsentCadetId = where.subjectCadetId; return { count: 1 }; } },
      biometricEnrollment: { updateMany: async ({ where, data }: any) => { revokedEnrollmentCadetId = where.cadetId; assert.strictEqual(data.status, 'REVOKED'); assert.strictEqual(data.encryptedTemplate, null); return { count: 1 }; } },
      biometricTemplate: { deleteMany: async ({ where }: any) => { deletedCadetId = where.cadetId; return { count: 1 }; } },
      auditLog: { create: async ({ data }: any) => { revocationAuditAction = data.action; return { id: 'audit-test' }; } },
    });
    const denied = createMockRes();
    await revokeBiometricConsent({ params: { cadetId: 'another-cadet' }, user: { id: 'cadet-self', role: 'CADET', fullName: 'Cadet' } } as any, denied as any);
    assert.strictEqual(denied.statusCode, 403);
    assert.strictEqual(deletedCadetId, '');
    recordResult('Security Test 28: Cadet cannot revoke another cadet biometric consent', true);

    const revoked = createMockRes();
    await revokeBiometricConsent({ params: { cadetId: 'cadet-self' }, user: { id: 'cadet-self', role: 'CADET', fullName: 'Cadet' } } as any, revoked as any);
    assert.strictEqual(revoked.statusCode, 200);
    assert.strictEqual(deletedCadetId, 'cadet-self');
    assert.strictEqual(revokedConsentCadetId, 'cadet-self');
    assert.strictEqual(revokedEnrollmentCadetId, 'cadet-self');
    assert.strictEqual(revocationAuditAction, 'BIOMETRIC_CONSENT_REVOKED');
    assert.strictEqual(revoked.body.deleted, true);
    recordResult('Security Test 29: Own consent revocation deletes template and writes audit event', true);
  } catch (err: any) {
    recordResult('Security Tests 28-29: Consent revocation', false, err.message);
  }

  // Restore notification boundary mocks
  (attendanceNotificationService as any).triggerPresentAttendanceNotifications = originalTriggerPresent;
  (attendanceNotificationService as any).triggerAbsentAttendanceNotifications = originalTriggerAbsent;
  if (originalQueueNotification) {
    (attendanceNotificationService as any).queueAttendanceNotification = originalQueueNotification;
  }

  // Restore environment & Prisma mocks
  delete process.env.ENABLE_BIOMETRIC_ATTENDANCE;
  (prisma.trainingSession as any).findUnique = originalSessionFindUnique;
  (prisma.trainingSession as any).findFirst = originalSessionFindFirst;
  (prisma.user as any).findMany = originalUserFindMany;
  (prisma.user as any).findFirst = originalUserFindFirst;
  (prisma.biometricTemplate as any).findMany = originalBiometricFindMany;
  (prisma.leave as any).findFirst = originalLeaveFindFirst;
  (prisma.trainingAttendance as any).findUnique = originalAttendanceFindUnique;
  (prisma.seniorAssignment as any).findMany = originalSeniorAssignmentFindMany;
  (prisma.auditLog as any).create = originalAuditLogCreate;
  if ((prisma as any).attendanceNotification) {
    (prisma as any).attendanceNotification.create = originalAttendanceNotificationCreate;
  }
  (prisma.$transaction as any) = originalTransaction;

  console.log('\n===============================================================');
  console.log(`  FINAL RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('===============================================================\n');

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
