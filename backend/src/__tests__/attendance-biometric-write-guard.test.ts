import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { recordVerifiedBiometricAttendance } from '../controllers/attendance.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; },
});

async function run(): Promise<void> {
  const cadet = { id: 'SYNTH-Cadet-01', fullName: 'Synthetic Volunteer', regimentalNumber: 'SYNTH-CADET-01', phone: null };
  const session = {
    id: 'SYNTH-SESSION-01',
    title: 'Synthetic local volunteer session',
    activity: 'Synthetic test',
    date: new Date('2026-12-01T00:00:00.000Z'),
    status: 'ACTIVE',
    expectedCount: 1,
    targetPlatoon: 'Synthetic Test Platoon',
    activeOperatorId: 'SYNTH-OPERATOR-01',
    operatorLeaseToken: 'synthetic-lease-token',
    operatorLockExpiresAt: new Date(Date.now() + 60_000),
  };
  const originals = {
    seniorAssignments: prisma.seniorAssignment.findMany,
    userFindMany: prisma.user.findMany,
    userFindFirst: prisma.user.findFirst,
    userFindUnique: prisma.user.findUnique,
    sessionFindFirst: prisma.trainingSession.findFirst,
    sessionUpdateMany: prisma.trainingSession.updateMany,
    attendanceFindUnique: prisma.trainingAttendance.findUnique,
    attendanceUpsert: prisma.trainingAttendance.upsert,
    attendanceCount: prisma.trainingAttendance.count,
    enrollmentFindFirst: prisma.biometricEnrollment.findFirst,
    verificationAttemptCreate: prisma.biometricVerificationAttempt.create,
    leaveFindFirst: prisma.leave.findFirst,
    auditCreate: prisma.auditLog.create,
    transaction: prisma.$transaction,
    queryRaw: prisma.$queryRaw,
  };
  let attendanceWrites = 0;
  let verificationAttemptWrites = 0;
  let enrollmentWhere: any;

  try {
    (prisma.seniorAssignment as any).findMany = async () => [{ cadetId: cadet.id }];
    (prisma.user as any).findMany = async () => [{ platoonName: 'Synthetic Test Platoon' }];
    (prisma.user as any).findFirst = async () => cadet;
    (prisma.user as any).findUnique = async () => ({ id: 'SYNTH-OPERATOR-01', fullName: 'Synthetic Local Operator', role: 'SENIOR', status: 'ACTIVE' });
    (prisma.trainingSession as any).findFirst = async () => session;
    (prisma.trainingSession as any).updateMany = async () => ({ count: 1 });
    (prisma.trainingAttendance as any).findUnique = async () => null;
    (prisma.trainingAttendance as any).upsert = async () => { attendanceWrites += 1; throw new Error('must not persist attendance'); };
    (prisma.trainingAttendance as any).count = async () => 0;
    // Simulate consent/enrollment revocation after face verification but before
    // the transaction's canonical attendance write.
    (prisma.biometricEnrollment as any).findFirst = async (args: any) => { enrollmentWhere = args.where; return null; };
    (prisma.biometricVerificationAttempt as any).create = async () => { verificationAttemptWrites += 1; throw new Error('must not persist a successful attempt'); };
    (prisma.leave as any).findFirst = async () => null;
    (prisma.auditLog as any).create = async () => { throw new Error('must not audit a rejected attendance write'); };
    (prisma as any).$transaction = async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma);
    (prisma as any).$queryRaw = async (query: any) => query.sql.includes('public."User"') ? [{ id: cadet.id }] : [];

    const res = response();
    await recordVerifiedBiometricAttendance(
      {
        user: {
          id: 'SYNTH-OPERATOR-01',
          fullName: 'Synthetic Local Operator',
          regimentalNumber: 'SYNTH-OP-01',
          collegeRollNumber: 'SYNTH-ROLL-OP-01',
          email: 'operator@example.invalid',
          role: 'SENIOR',
          status: 'ACTIVE',
          platoonName: 'Synthetic Test Platoon',
        },
        params: { sessionId: session.id },
        body: { cadetId: 'CLIENT-SUPPLIED-ID', status: 'PRESENT' },
      } as any,
      res as any,
      {
        cadetId: cadet.id,
        confidenceScore: 0.99,
        providerId: 'synthetic-provider',
        livenessOutcome: 'SYNTHETIC_PASS',
        leaseToken: session.operatorLeaseToken,
        verificationBinding: {
          cadetId: cadet.id,
          enrollmentId: 'SYNTH-ENROLLMENT-01',
          consentGrantId: 'SYNTH-CONSENT-01',
          encryptedTemplateSha256: 'a'.repeat(64),
          purpose: 'ATTENDANCE_1_TO_1',
        },
      },
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body?.code, 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED');
    assert.equal(attendanceWrites, 0);
    assert.equal(verificationAttemptWrites, 0);
    assert.equal(enrollmentWhere.id, 'SYNTH-ENROLLMENT-01');
    assert.equal(enrollmentWhere.consentGrantId, 'SYNTH-CONSENT-01');
    assert.equal(enrollmentWhere.consent.is.id, 'SYNTH-CONSENT-01');
  } finally {
    (prisma.seniorAssignment as any).findMany = originals.seniorAssignments;
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.trainingSession as any).findFirst = originals.sessionFindFirst;
    (prisma.trainingSession as any).updateMany = originals.sessionUpdateMany;
    (prisma.trainingAttendance as any).findUnique = originals.attendanceFindUnique;
    (prisma.trainingAttendance as any).upsert = originals.attendanceUpsert;
    (prisma.trainingAttendance as any).count = originals.attendanceCount;
    (prisma.biometricEnrollment as any).findFirst = originals.enrollmentFindFirst;
    (prisma.biometricVerificationAttempt as any).create = originals.verificationAttemptCreate;
    (prisma.leave as any).findFirst = originals.leaveFindFirst;
    (prisma.auditLog as any).create = originals.auditCreate;
    (prisma as any).$transaction = originals.transaction;
    (prisma as any).$queryRaw = originals.queryRaw;
  }

  console.log('[PASS] Synthetic revoked enrollment blocks canonical biometric attendance and attempt writes inside the transaction.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
