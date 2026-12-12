import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import * as attendance from '../controllers/attendance.controller';
import * as faceClient from '../services/localFaceService.client';
import * as selectedVerification from '../services/biometricSelectedCadetVerification.service';
import { verifyOneToOneAttendance } from '../controllers/biometricOneToOne.controller';

const response = () => ({ statusCode: 200, body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const originals = {
    enabled: faceClient.isLocalBiometricVolunteerEnabled,
    scope: attendance.getAttendanceSessionAccessScope,
    eligible: attendance.getEligibleCadetsForMuster,
    write: attendance.recordVerifiedBiometricAttendance,
    verify: selectedVerification.verifySelectedCadetFace,
    user: prisma.user.findUnique,
    session: prisma.trainingSession.findFirst,
  };
  const binding = {
    cadetId: 'SYNTH-CADET', enrollmentId: 'SYNTH-ENROLLMENT', consentGrantId: 'SYNTH-CONSENT',
    encryptedTemplateSha256: 'a'.repeat(64),
  };
  let sessionStatus = 'ACTIVE';
  let sessionLease = 'LEASE-1';
  let verifierCalls = 0;
  let writerCalls = 0;
  let receivedProof: any;
  try {
    (faceClient as any).isLocalBiometricVolunteerEnabled = () => true;
    (attendance as any).getAttendanceSessionAccessScope = async () => ({
      authorizedCadetIds: ['SYNTH-CADET'], where: { id: 'SYNTH-SESSION' },
    });
    (attendance as any).getEligibleCadetsForMuster = async () => [{ id: 'SYNTH-CADET' }];
    (prisma.user as any).findUnique = async () => ({ id: 'SYNTH-OPERATOR', role: 'SENIOR', status: 'ACTIVE' });
    (prisma.trainingSession as any).findFirst = async () => ({
      id: 'SYNTH-SESSION', date: new Date('2026-12-10'), status: sessionStatus,
      targetPlatoon: 'TEST-PLATOON', activeOperatorId: 'SYNTH-OPERATOR',
      operatorLeaseToken: sessionLease, operatorLockExpiresAt: new Date(Date.now() + 60_000),
    });
    (selectedVerification as any).verifySelectedCadetFace = async (params: any) => {
      verifierCalls += 1;
      assert.deepEqual(params.authorizedCadetIds, new Set(['SYNTH-CADET']));
      assert.equal(params.cadetId, 'SYNTH-CADET');
      assert.equal(params.frames.length, 3);
      return { accepted: true, confidence: .92, binding, reason: 'MATCH', votes: 2, cadetId: binding.cadetId, frames: [] };
    };
    (attendance as any).recordVerifiedBiometricAttendance = async (_req: unknown, res: any, proof: unknown) => {
      writerCalls += 1; receivedProof = proof;
      res.status(200).json({ success: true, record: { id: 'SYNTH-ATTENDANCE' } });
    };

    const request = (role = 'SENIOR', body: Record<string, unknown> = { cadetId: 'SYNTH-CADET', leaseToken: 'LEASE-1' }) => ({
      user: { id: 'SYNTH-OPERATOR', role }, params: { sessionId: 'SYNTH-SESSION' }, body,
      files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic-jpeg'), mimetype: 'image/jpeg', size: 14 })),
    } as any);

    let res = response();
    await verifyOneToOneAttendance(request('CADET'), res as any);
    assert.equal(res.statusCode, 403);

    res = response();
    await verifyOneToOneAttendance(request('SENIOR', {
      cadetId: 'SYNTH-CADET', leaseToken: 'LEASE-1', authorizedCadetIds: ['SYNTH-CADET'],
    }), res as any);
    assert.equal(res.statusCode, 400, 'browser-supplied permission lists are rejected');

    res = response();
    await verifyOneToOneAttendance(request('SENIOR', { cadetId: 'OUT-OF-SCOPE', leaseToken: 'LEASE-1' }), res as any);
    assert.equal(res.statusCode, 403);
    assert.equal(verifierCalls, 0);

    sessionStatus = 'PAUSED';
    res = response();
    await verifyOneToOneAttendance(request(), res as any);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'SESSION_NOT_ACTIVE');
    sessionStatus = 'ACTIVE';

    sessionLease = 'REPLACED-LEASE';
    res = response();
    await verifyOneToOneAttendance(request(), res as any);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'STALE_OPERATOR_LEASE');
    sessionLease = 'LEASE-1';

    res = response();
    await verifyOneToOneAttendance(request(), res as any);
    assert.equal(res.statusCode, 200);
    assert.equal(writerCalls, 1);
    assert.deepEqual(receivedProof.verificationBinding, binding);
    assert.equal(receivedProof.cadetId, binding.cadetId);
    console.log('[PASS] 1:1 controller derives operator/session scope server-side, rejects browser permission data, and sends only the internal binding to the canonical writer.');
  } finally {
    (faceClient as any).isLocalBiometricVolunteerEnabled = originals.enabled;
    (attendance as any).getAttendanceSessionAccessScope = originals.scope;
    (attendance as any).getEligibleCadetsForMuster = originals.eligible;
    (attendance as any).recordVerifiedBiometricAttendance = originals.write;
    (selectedVerification as any).verifySelectedCadetFace = originals.verify;
    (prisma.user as any).findUnique = originals.user;
    (prisma.trainingSession as any).findFirst = originals.session;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
