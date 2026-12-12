import './test-isolation-guard';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { prisma } from '../db';
import { recordVerifiedBiometricAttendance } from '../controllers/attendance.controller';
import * as notifications from '../services/attendanceNotification.service';

const response = () => ({ statusCode: 200, body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const cadet = { id: 'SYNTH-C1', fullName: 'Synthetic Cadet', regimentalNumber: 'TEST-C1', phone: null };
  const ciphertext = 'nccbio:v1:synthetic-ciphertext';
  const binding = {
    cadetId: cadet.id, enrollmentId: 'ENROLLMENT-1', consentGrantId: 'CONSENT-1',
    encryptedTemplateSha256: createHash('sha256').update(ciphertext).digest('hex'),
    purpose: 'ATTENDANCE_1_TO_1' as const,
  };
  const enrollment = { id: binding.enrollmentId, cadetId: cadet.id, consentGrantId: binding.consentGrantId, encryptedTemplate: ciphertext };
  const session = {
    id: 'SESSION-1', title: 'Synthetic session', activity: 'Test', date: new Date('2026-12-10T00:00:00.000Z'),
    status: 'ACTIVE', expectedCount: 1, targetPlatoon: 'TEST-PLATOON', activeOperatorId: 'OP-1',
    operatorLeaseToken: 'LEASE-1', operatorLockExpiresAt: new Date(Date.now() + 60_000),
  };
  const originals: Record<string, any> = {
    userFindMany: prisma.user.findMany, userFindFirst: prisma.user.findFirst, userFindUnique: prisma.user.findUnique,
    seniorAssignments: prisma.seniorAssignment.findMany, sessionFindFirst: prisma.trainingSession.findFirst,
    sessionUpdateMany: prisma.trainingSession.updateMany, attendanceFindUnique: prisma.trainingAttendance.findUnique,
    attendanceCreate: prisma.trainingAttendance.create, attendanceUpsert: prisma.trainingAttendance.upsert,
    attendanceCount: prisma.trainingAttendance.count, enrollmentFindFirst: prisma.biometricEnrollment.findFirst,
    attemptCreate: prisma.biometricVerificationAttempt.create, leaveFindFirst: prisma.leave.findFirst,
    auditCreate: prisma.auditLog.create, transaction: prisma.$transaction,
    queryRaw: prisma.$queryRaw,
    notify: notifications.triggerPresentAttendanceNotifications,
  };
  let currentEnrollment: any = enrollment;
  let createMode: 'success' | 'unique-conflict' = 'success';
  let createCount = 0;
  let sessionLeaseWriteGuard: any;
  let sessionUpdateCount = 1;
  let pendingAttendanceWrites = 0;
  let committedAttendanceWrites = 0;
  let enrollmentQueries: any[] = [];
  try {
    (prisma.user as any).findMany = async () => [{ platoonName: 'TEST-PLATOON' }];
    (prisma.user as any).findFirst = async () => cadet;
    (prisma.user as any).findUnique = async () => ({ id: 'OP-1', fullName: 'Synthetic Operator', role: 'SENIOR', status: 'ACTIVE' });
    (prisma.seniorAssignment as any).findMany = async () => [{ cadetId: cadet.id }];
    (prisma.trainingSession as any).findFirst = async () => session;
    (prisma.trainingSession as any).updateMany = async (args: any) => {
      if (args.where.operatorLeaseToken) {
        sessionLeaseWriteGuard = args.where;
        return { count: sessionUpdateCount };
      }
      return { count: 1 };
    };
    (prisma.trainingAttendance as any).findUnique = async () => null;
    (prisma.trainingAttendance as any).create = async (args: any) => {
      createCount += 1;
      if (createMode === 'unique-conflict') throw Object.assign(new Error('unique constraint'), { code: 'P2002' });
      pendingAttendanceWrites += 1;
      return { id: 'ATTENDANCE-1', ...args.data, cadet };
    };
    (prisma.trainingAttendance as any).upsert = async () => { throw new Error('1:1 must use create-only persistence'); };
    (prisma.trainingAttendance as any).count = async () => 1;
    (prisma.biometricEnrollment as any).findFirst = async (args: any) => { enrollmentQueries.push(args.where); return currentEnrollment; };
    (prisma.biometricVerificationAttempt as any).create = async () => ({ id: 'ATTEMPT-1' });
    (prisma.leave as any).findFirst = async () => null;
    (prisma.auditLog as any).create = async () => ({ id: 'AUDIT-1' });
    (prisma as any).$queryRaw = async (query: any) => query.sql.includes('public."User"') ? [{ id: cadet.id }] : [];
    (notifications as any).triggerPresentAttendanceNotifications = async () => undefined;
    (prisma as any).$transaction = async (callback: (tx: typeof prisma) => Promise<unknown>) => {
      try {
        const result = await callback(prisma);
        committedAttendanceWrites += pendingAttendanceWrites;
        pendingAttendanceWrites = 0;
        return result;
      } catch (error) {
        pendingAttendanceWrites = 0;
        throw error;
      }
    };

    const req = {
      user: { id: 'OP-1', fullName: 'Synthetic Operator', regimentalNumber: 'TEST-OP', collegeRollNumber: 'TEST-OP', email: 'op@example.invalid', role: 'SENIOR', status: 'ACTIVE', platoonName: 'TEST-PLATOON' },
      params: { sessionId: session.id }, body: { cadetId: 'BROWSER-OVERRIDE', status: 'ABSENT' },
    } as any;
    const proof = {
      cadetId: cadet.id, confidenceScore: .94, providerId: 'synthetic-provider',
      livenessOutcome: 'SYNTHETIC_2_OF_3', leaseToken: 'LEASE-1', verificationBinding: binding,
    };

    // A missing/revoked consent or any enrollment/template replacement during
    // inference must fail in the transaction before attempt/attendance writes.
    for (const replacement of [null, { ...enrollment, id: 'ENROLLMENT-2' },
      { ...enrollment, consentGrantId: 'CONSENT-2' }, { ...enrollment, encryptedTemplate: 'rotated-template' }]) {
      currentEnrollment = replacement;
      const before = createCount;
      const res = response();
      await recordVerifiedBiometricAttendance(req, res as any, proof);
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
      assert.equal(createCount, before, 'stale proof must never write attendance');
    }

    currentEnrollment = enrollment;
    enrollmentQueries = [];
    const success = response();
    await recordVerifiedBiometricAttendance(req, success as any, proof);
    assert.equal(success.statusCode, 200);
    assert.equal(success.body.success, true);
    assert.equal(createCount, 1);
    assert.equal(committedAttendanceWrites, 1);
    assert.equal(sessionLeaseWriteGuard.activeOperatorId, 'OP-1');
    assert.equal(sessionLeaseWriteGuard.operatorLeaseToken, 'LEASE-1');
    assert.ok(sessionLeaseWriteGuard.operatorLockExpiresAt.gt instanceof Date);
    assert.equal(enrollmentQueries.at(-1).id, binding.enrollmentId);
    assert.equal(enrollmentQueries.at(-1).consentGrantId, binding.consentGrantId);
    assert.equal(enrollmentQueries.at(-1).consent.is.id, binding.consentGrantId);

    createMode = 'unique-conflict';
    const duplicate = response();
    await recordVerifiedBiometricAttendance(req, duplicate as any, proof);
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.body.code, 'ALREADY_MARKED');
    assert.equal(createCount, 2);

    createMode = 'success';
    sessionUpdateCount = 0; // Models session closure or lease expiry winning the final CAS.
    const leaseExpired = response();
    const committedBeforeLeaseLoss = committedAttendanceWrites;
    await recordVerifiedBiometricAttendance(req, leaseExpired as any, proof);
    assert.equal(leaseExpired.statusCode, 409);
    assert.equal(leaseExpired.body.code, 'STALE_OPERATOR_LEASE');
    assert.equal(committedAttendanceWrites, committedBeforeLeaseLoss, 'failed final session/lease CAS rolls back the staged attendance write');
    assert.equal(pendingAttendanceWrites, 0);
    console.log('[PASS] Canonical writer binds exact enrollment/consent/template inside transaction, uses create-only 1:1 attendance persistence, and maps concurrent unique conflicts to duplicate responses.');
    console.log('[PASS] Final session status/operator/lease compare-and-set prevents a closed or expired session from committing attendance.');
  } finally {
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.seniorAssignment as any).findMany = originals.seniorAssignments;
    (prisma.trainingSession as any).findFirst = originals.sessionFindFirst;
    (prisma.trainingSession as any).updateMany = originals.sessionUpdateMany;
    (prisma.trainingAttendance as any).findUnique = originals.attendanceFindUnique;
    (prisma.trainingAttendance as any).create = originals.attendanceCreate;
    (prisma.trainingAttendance as any).upsert = originals.attendanceUpsert;
    (prisma.trainingAttendance as any).count = originals.attendanceCount;
    (prisma.biometricEnrollment as any).findFirst = originals.enrollmentFindFirst;
    (prisma.biometricVerificationAttempt as any).create = originals.attemptCreate;
    (prisma.leave as any).findFirst = originals.leaveFindFirst;
    (prisma.auditLog as any).create = originals.auditCreate;
    (prisma as any).$transaction = originals.transaction;
    (prisma as any).$queryRaw = originals.queryRaw;
    (notifications as any).triggerPresentAttendanceNotifications = originals.notify;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
