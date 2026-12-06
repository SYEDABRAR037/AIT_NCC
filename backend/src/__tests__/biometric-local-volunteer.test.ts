import './test-isolation-guard';
import assert from 'node:assert/strict';
import { BIOMETRIC_CONSENT_PURPOSE, buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { confirmTwoOfThree } from '../services/biometricConsensus.service';
import { prisma } from '../db';
import * as attendanceController from '../controllers/attendance.controller';
import { toBiometricAttendanceConfirmation } from '../controllers/attendance.controller';
import { analyzeVolunteerEnrollmentSample, enrollVolunteerFace, safeEnrollmentDiagnostics, scanVolunteerFaceAttendance, startVolunteerActiveLiveness, observeVolunteerActiveLiveness } from '../controllers/biometricVolunteer.controller';
import { isExpectedEnrollmentPose } from '../services/biometricEnrollmentCapture.service';

const response = () => ({ statusCode: 200, body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  // MOCK: frame decisions are synthetic service responses; no image/model or DB is used.
  assert.deepEqual(confirmTwoOfThree([
    { verdict: 'MATCH', matched_subject: 'TEST-CADET-A' },
    { verdict: 'NO_FACE' },
    { verdict: 'MATCH', matched_subject: 'TEST-CADET-A' },
  ]), { subjectId: 'TEST-CADET-A', votes: 2 });
  assert.equal(confirmTwoOfThree([
    { verdict: 'MATCH', matched_subject: 'TEST-CADET-A' },
    { verdict: 'MATCH', matched_subject: 'TEST-CADET-B' },
    { verdict: 'NO_MATCH' },
  ]), null);
  assert.equal(confirmTwoOfThree([
    { verdict: 'MATCH', matched_subject: 'TEST-CADET-A' },
    { verdict: 'SPOOF_SUSPECTED' },
    { verdict: 'NO_FACE' },
  ]), null);

  // AES-GCM round-trip for server-produced SFace embeddings; descriptor stays encrypted in storage.
  const bytes = Buffer.alloc(32, 7);
  const keyring = { activeKeyId: 'test-key', keys: { 'test-key': bytes } };
  const descriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
  const payload = buildBiometricPayload(descriptor, 'TEST-CADET-A', { id: 'TEST-OPERATOR', role: 'SENIOR' }, {
    modelName: 'test-model', modelVersion: 'test-version', consentPolicyVersion: 'test-policy',
  }, SFACE_DESCRIPTOR_FORMAT);
  payload.captureStatus = 'SERVER_VERIFIED';
  const ciphertext = encryptBiometricPayload(payload, 'TEST-CADET-A', keyring);
  assert.equal(ciphertext.includes('TEST-CADET-A'), false);
  const restored = decryptBiometricPayload(ciphertext, 'TEST-CADET-A', keyring);
  assert.deepEqual(restored.descriptor, descriptor);
  assert.equal(restored.consent.purpose, 'ATTENDANCE_1_TO_1');

  // MOCK: guard/controller tests use synthetic requests and Prisma stubs;
  // no camera frames, face service, or database connection is used.
  const enrollDenied = response();
  await enrollVolunteerFace({ user: { id: 'SYNTH-CADET', role: 'CADET' }, body: { cadetId: 'SYNTH-OTHER-CADET' }, files: [] } as any, enrollDenied as any);
  assert.equal(enrollDenied.statusCode, 403, 'cadets cannot enroll another account');
  assert.equal(enrollDenied.body.code, 'BIOMETRIC_SUBJECT_MISMATCH');
  const scanDenied = response();
  await scanVolunteerFaceAttendance({ user: { id: 'SYNTH-CADET', role: 'CADET' }, params: { sessionId: 'SYNTH-SESSION' }, files: [] } as any, scanDenied as any);
  assert.equal(scanDenied.statusCode, 403, 'cadets cannot operate attendance scanning');
  const missingLease = response();
  await scanVolunteerFaceAttendance({
    user: { id: 'SYNTH-OPERATOR', role: 'SENIOR' }, params: { sessionId: 'SYNTH-SESSION' }, body: {},
    files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
  } as any, missingLease as any);
  assert.equal(missingLease.statusCode, 409, 'biometric scan rejects a missing scanner lease before any database access');
  assert.equal(missingLease.body.code, 'STALE_OPERATOR_LEASE');

  // Local-only sample analysis is fail-closed in the test/hosted-style runtime,
  // and its public diagnostics allowlist cannot leak identity or embeddings.
  const analysisDisabled = response();
  await analyzeVolunteerEnrollmentSample({
    user: { id: 'SYNTH-OPERATOR', role: 'SENIOR' }, body: { cadetId: 'SYNTH-CADET' },
    file: { buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 },
  } as any, analysisDisabled as any);
  assert.equal(analysisDisabled.statusCode, 503);
  assert.equal(analysisDisabled.body.code, 'LOCAL_VOLUNTEER_MODE_REQUIRED');
  const safeDiagnostics = safeEnrollmentDiagnostics({
    verdict: 'MATCH', detection_score: 0.99, face_width_px: 150, face_height_px: 180,
    blur_metric: 60, liveness_score: 0.9, pose: 'FRONT', embedding: Array(128).fill(0.5),
    phone: '+10000000000', fullName: 'Synthetic Cadet',
  });
  assert.equal(safeDiagnostics.pose, 'FRONT');
  assert.equal(safeDiagnostics.faceWidthPx, 150);
  assert.equal(Object.hasOwn(safeDiagnostics, 'embedding'), false);
  assert.equal(Object.hasOwn(safeDiagnostics, 'phone'), false);
  assert.equal(Object.hasOwn(safeDiagnostics, 'fullName'), false);
  assert.deepEqual(['FRONT', 'FRONT', 'FRONT', 'FRONT', 'FRONT'].map((pose, index) => isExpectedEnrollmentPose(index, pose, 5)), [true, true, true, true, true]);
  assert.deepEqual(['FRONT', 'FRONT', 'FRONT'].map((pose, index) => isExpectedEnrollmentPose(index, pose, 3)), [true, true, true]);
  assert.equal(isExpectedEnrollmentPose(5, 'FRONT'), false, 'backend rejects extra samples');
  const confirmation = toBiometricAttendanceConfirmation({ id: 'SYNTH-RECORD', status: 'PRESENT', createdAt: new Date(0), cadet: { id: 'SYNTH-CADET', fullName: 'Synthetic Cadet', regimentalNumber: 'MH24SDA100301', phone: '+10000000000', email: 'cadet@example.invalid' } });
  assert.deepEqual(confirmation.cadet, { fullName: 'Synthetic Cadet', regimentalNumber: 'MH24SDA100301' });

  const challengeStartDenied = response();
  await startVolunteerActiveLiveness({ user: { id: 'SYNTH-CADET', role: 'CADET' }, params: { sessionId: 'SYNTH-SESSION' }, body: {} } as any, challengeStartDenied as any);
  assert.equal(challengeStartDenied.statusCode, 403, 'cadets cannot issue scanner challenges');
  const challengeFrameDenied = response();
  await observeVolunteerActiveLiveness({ user: { id: 'SYNTH-CADET', role: 'CADET' }, params: { sessionId: 'SYNTH-SESSION', challengeId: 'synthetic' }, body: {} } as any, challengeFrameDenied as any);
  assert.equal(challengeFrameDenied.statusCode, 403, 'cadets cannot submit scanner challenge frames');

  const originals = {
    authorized: attendanceController.getAuthorizedCadetIds,
    userFindFirst: prisma.user.findFirst,
    consentFindFirst: prisma.biometricConsent.findFirst,
  };
  try {
    (attendanceController as any).getAuthorizedCadetIds = async () => ['SYNTH-CADET'];
    (prisma.user as any).findFirst = async () => ({ id: 'SYNTH-CADET', fullName: 'Synthetic Cadet' });
    (prisma.biometricConsent as any).findFirst = async () => null;
    const noConsent = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-OPERATOR', role: 'SENIOR', fullName: 'Synthetic Operator' },
      body: { cadetId: 'SYNTH-CADET' },
      files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, noConsent as any);
    assert.equal(noConsent.statusCode, 409);
    assert.equal(noConsent.body.code, 'ACTIVE_SUBJECT_CONSENT_REQUIRED');
  } finally {
    (attendanceController as any).getAuthorizedCadetIds = originals.authorized;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.biometricConsent as any).findFirst = originals.consentFindFirst;
  }

  console.log('[PASS] MOCK 2-of-3 consensus rejects split, single, and non-match votes.');
  console.log('[PASS] AES-256-GCM stores and reads a server-generated SFace descriptor without exposing plaintext.');
  console.log('[PASS] MOCK authorization denies cadet scanning and cross-account enrollment; staff enrollment still requires cadet-authored consent.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
