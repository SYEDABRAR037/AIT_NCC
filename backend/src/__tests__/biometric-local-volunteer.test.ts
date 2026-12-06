import './test-isolation-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { BIOMETRIC_CONSENT_PURPOSE, buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { confirmTwoOfThree } from '../services/biometricConsensus.service';
import { prisma } from '../db';
import * as attendanceController from '../controllers/attendance.controller';
import { toBiometricAttendanceConfirmation } from '../controllers/attendance.controller';
import { analyzeVolunteerEnrollmentSample, enrollVolunteerFace, safeChallengeDiagnostics, safeEnrollmentDiagnostics, scanVolunteerFaceAttendance, startVolunteerActiveLiveness, observeVolunteerActiveLiveness, summarizeEnrollmentSampleQuality } from '../controllers/biometricVolunteer.controller';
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
  const challengeDiagnostics = safeChallengeDiagnostics({ verdict: 'FACE_BACKLIT', detection_score: 0.98, face_width_px: 268,
    face_height_px: 398, blur_metric: 37.07, liveness_score: 0.11, embedding: Array(128).fill(1), blink_state: 'NOT_STARTED' }, 'ERROR', 53);
  assert.deepEqual(challengeDiagnostics, { verdict: 'FACE_BACKLIT', detectionScore: 0.98, faceWidthPx: 268,
    faceHeightPx: 398, blur: 37.07, livenessScore: 0.11, bestMatchScore: null, margin: null, roundTripMs: 53,
    confirmationState: 'ACTIVE_CHALLENGE_REJECTED', blinkState: 'NOT_STARTED' });
  assert.equal(Object.hasOwn(challengeDiagnostics, 'embedding'), false);
  assert.deepEqual(summarizeEnrollmentSampleQuality([{ quality_score: 0.5 }, { quality_score: 0.6 }, { quality_score: 0.7 }]), {
    qualityScore: 0.6, sampleQualityScores: [0.5, 0.6, 0.7],
  });
  assert.throws(() => summarizeEnrollmentSampleQuality([{ quality_score: 1.2 }]), /ENROLLMENT_SAMPLE_QUALITY_INVALID/);

  // MOCK: synthetic loopback face-service and Prisma transaction verify that
  // per-sample scores are persisted without sending images or touching a DB.
  const originalEnv = { ...process.env };
  const enrollOriginals = {
    userFindFirst: prisma.user.findFirst,
    consentFindFirst: prisma.biometricConsent.findFirst,
    transaction: prisma.$transaction,
    userFindFirstTx: prisma.user.findFirst,
    consentFindFirstTx: prisma.biometricConsent.findFirst,
    templateFindMany: prisma.biometricTemplate.findMany,
    templateUpsert: prisma.biometricTemplate.upsert,
    enrollmentUpsert: prisma.biometricEnrollment.upsert,
    auditCreate: prisma.auditLog.create,
  };
  const persisted: any = {};
  const sampleScores = [0.51, 0.61, 0.71];
  const fakeService = createServer((request, result) => {
    let index = 0;
    request.on('data', () => { index = (index + 1) % sampleScores.length; });
    request.on('end', () => {
      const score = sampleScores[persisted.requestCount || 0];
      persisted.requestCount = (persisted.requestCount || 0) + 1;
      result.writeHead(200, { 'content-type': 'application/json' });
      result.end(JSON.stringify({ verdict: 'MATCH', quality_score: score, liveness_score: 0.91, embedding: [1, ...Array(127).fill(0)], pose: 'FRONT' }));
    });
  });
  await new Promise<void>((resolve) => fakeService.listen(0, '127.0.0.1', resolve));
  const fakeAddress = fakeService.address();
  try {
    Object.assign(process.env, {
      NODE_ENV: 'development', BIOMETRICS_ENABLED: 'true', BIOMETRIC_LOCAL_VOLUNTEER_MODE: 'true',
      FACE_SERVICE_URL: `http://127.0.0.1:${(fakeAddress as any).port}`, FACE_SERVICE_SECRET: 'x'.repeat(40),
      ENROLL_SAMPLE_COUNT: '3', ENROLL_SAMPLE_MIN: '0.60', ENROLL_DUPLICATE_MIN: '0.68',
      BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID: 'test-key',
      BIOMETRIC_ENCRYPTION_KEYS: JSON.stringify({ 'test-key': Buffer.alloc(32, 9).toString('base64') }),
      BIOMETRIC_MODEL_NAME: 'synthetic-model', BIOMETRIC_MODEL_VERSION: 'synthetic-version',
      BIOMETRIC_CONSENT_POLICY_VERSION: 'synthetic-policy',
    });
    (prisma.user as any).findFirst = async () => ({ id: 'SELF-CONSENTED-CADET', fullName: 'Synthetic Cadet' });
    (prisma.biometricConsent as any).findFirst = async () => ({ id: 'CONSENT-1', purpose: BIOMETRIC_CONSENT_PURPOSE, policyVersion: 'synthetic-policy', consentedAt: new Date(0), providerType: 'SUBJECT' });
    (prisma as any).$transaction = async (callback: any) => callback({
      user: { findFirst: async () => ({ id: 'SELF-CONSENTED-CADET' }) },
      biometricConsent: { findFirst: async () => ({ id: 'CONSENT-1' }) },
      biometricTemplate: {
        findMany: async () => [],
        upsert: async (args: any) => { persisted.template = args; },
      },
      biometricEnrollment: { upsert: async (args: any) => { persisted.enrollment = args; } },
      auditLog: { create: async () => ({}) },
    });
    const saved = response();
    await enrollVolunteerFace({
      user: { id: 'SELF-CONSENTED-CADET', role: 'CADET', fullName: 'Synthetic Cadet' },
      body: {}, files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic-frame'), mimetype: 'image/jpeg', size: 16 })),
    } as any, saved as any);
    assert.equal(saved.statusCode, 201);
    assert.deepEqual(persisted.enrollment.create.sampleQualityScores, [0.51, 0.61, 0.71]);
    assert.equal(persisted.enrollment.create.qualityScore, 0.61);
    console.log('[PASS] MOCK synthetic enrollment persists per-sample numeric quality scores in the transaction.');
  } finally {
    fakeService.close();
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    (prisma.user as any).findFirst = enrollOriginals.userFindFirst;
    (prisma.biometricConsent as any).findFirst = enrollOriginals.consentFindFirst;
    (prisma as any).$transaction = enrollOriginals.transaction;
    (prisma.biometricTemplate as any).findMany = enrollOriginals.templateFindMany;
    (prisma.biometricTemplate as any).upsert = enrollOriginals.templateUpsert;
    (prisma.biometricEnrollment as any).upsert = enrollOriginals.enrollmentUpsert;
    (prisma.auditLog as any).create = enrollOriginals.auditCreate;
  }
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
