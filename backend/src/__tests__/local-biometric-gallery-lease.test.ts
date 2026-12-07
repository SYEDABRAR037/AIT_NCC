import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { startAttendanceScanner } from '../controllers/attendanceLifecycle.controller';
import { localGalleryBlockReason } from '../services/localBiometricGallery.service';
import { isOperatorLockHeldByOther } from '../services/attendanceSessionControl.service';

const response = () => ({ statusCode: 200, body: undefined as any, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } });

async function run(): Promise<void> {
  const originalTransaction = prisma.$transaction;
  try {
    let claimWhere: any;
    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
      seniorAssignment: { findMany: async () => [{ cadetId: 'synthetic-cadet' }] },
      user: { findMany: async () => [{ platoonName: 'Alpha' }] },
      trainingSession: {
        findFirst: async () => ({ id: 'synthetic-session', status: 'ACTIVE', targetPlatoon: 'Unit Contingent', title: 'Synthetic muster' }),
        updateMany: async ({ where }: any) => { claimWhere = where; return { count: 1 }; },
        findUnique: async () => ({ id: 'synthetic-session', status: 'ACTIVE' }),
      },
      auditLog: { create: async () => undefined },
    });
    const res = response();
    await startAttendanceScanner({
      params: { sessionId: 'synthetic-session' }, body: {},
      user: { id: 'same-senior', role: 'SENIOR', fullName: 'Synthetic Senior' },
    } as any, res as any);
    assert.equal(res.statusCode, 200, 'the session owner can reacquire their own active session lease');
    assert.ok(claimWhere.OR.some((condition: any) => condition.activeOperatorId === 'same-senior'), 'same operator is an allowed atomic claim condition');
    assert.ok(claimWhere.OR.some((condition: any) => Object.hasOwn(condition, 'operatorLockExpiresAt') && condition.operatorLockExpiresAt === null), 'a legacy lease with no expiry is reclaimable');
    assert.ok(claimWhere.OR.some((condition: any) => condition.operatorLockExpiresAt?.lte instanceof Date), 'an expired lease is reclaimable');
    console.log('[PASS] MOCK: same Senior can reclaim their own scanner lease; null and expired leases are reclaimable atomically.');

    assert.equal(isOperatorLockHeldByOther({ activeOperatorId: 'other', operatorLockExpiresAt: null, callerUserId: 'caller' }), false);
    assert.equal(isOperatorLockHeldByOther({ activeOperatorId: 'other', operatorLockExpiresAt: new Date(Date.now() - 1), callerUserId: 'caller' }), false);
    console.log('[PASS] MOCK: abandoned and expired scanner leases do not block another currently authorized operator.');

    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'PENDING', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: true, templateCheck: 'OK' }), 'NO_ACTIVE_ENROLLMENT');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: null, templateExists: true, templateCheck: 'OK' }), 'CONSENT_REQUIRED');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: false }), 'TEMPLATE_MISSING');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: true, templateCheck: 'KEY_UNAVAILABLE' }), 'ENCRYPTION_KEY_UNAVAILABLE');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: true, templateCheck: 'FORMAT_UNSUPPORTED' }), 'TEMPLATE_FORMAT_UNSUPPORTED');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: true, templateCheck: 'INTEGRITY_FAILED' }), 'TEMPLATE_INTEGRITY_FAILED');
    assert.equal(localGalleryBlockReason({ enrollmentStatus: 'ENROLLED', consentPurpose: 'ATTENDANCE_1_TO_1', templateExists: true, templateCheck: 'OK' }), null);
    console.log('[PASS] Local gallery classifier distinguishes enrollment, consent, template and key failures without exposing template data.');
  } finally {
    (prisma as any).$transaction = originalTransaction;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
