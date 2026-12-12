import './test-isolation-guard';
import assert from 'node:assert/strict';
import { SFACE_DESCRIPTOR_FORMAT, buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload } from '../services/biometricCrypto.service';
import { SFACE_MODEL_NAME, SFACE_MODEL_VERSION } from '../services/sfaceRecognition.service';
import { confirmTwoOfThree } from '../services/biometricConsensus.service';
import { prisma } from '../db';
import * as attendanceController from '../controllers/attendance.controller';
import { enrollVolunteerFace, scanVolunteerFaceAttendance } from '../controllers/biometricVolunteer.controller';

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

  // MOCK: SFace-shaped 128-value descriptor metadata round-trips through the encrypted envelope.
  const bytes = Buffer.alloc(32, 7);
  const keyring = { activeKeyId: 'test-key', keys: { 'test-key': bytes } };
  const descriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
  const payload = buildBiometricPayload(descriptor, 'TEST-CADET-A', { id: 'TEST-OPERATOR', role: 'SENIOR' }, {
    modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION, consentPolicyVersion: '2026.12.v2',
  }, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
  payload.captureStatus = 'SERVER_VERIFIED';
  const ciphertext = encryptBiometricPayload(payload, 'TEST-CADET-A', keyring);
  assert.equal(ciphertext.includes('TEST-CADET-A'), false);
  const restored = decryptBiometricPayload(ciphertext, 'TEST-CADET-A', keyring);
  assert.deepEqual(restored.descriptor, descriptor);
  assert.equal(restored.descriptorFormat, SFACE_DESCRIPTOR_FORMAT);
  assert.equal(restored.modelName, SFACE_MODEL_NAME);
  assert.equal(restored.modelVersion, SFACE_MODEL_VERSION);
  assert.equal(restored.consent.purpose, 'ATTENDANCE_1_TO_N');

  // MOCK: guard/controller tests use synthetic requests and Prisma stubs;
  // no camera frames, face service, or database connection is used.
  const enrollDenied = response();
  await enrollVolunteerFace({ user: { id: 'SYNTH-CADET', role: 'CADET' }, body: { cadetId: 'SYNTH-CADET' }, files: [] } as any, enrollDenied as any);
  assert.equal(enrollDenied.statusCode, 403, 'cadets cannot use staff-mediated enrollment');
  const scanDenied = response();
  await scanVolunteerFaceAttendance({ user: { id: 'SYNTH-CADET', role: 'CADET' }, params: { sessionId: 'SYNTH-SESSION' }, files: [] } as any, scanDenied as any);
  assert.equal(scanDenied.statusCode, 403, 'cadets cannot operate attendance scanning');
  const missingLease = response();
  await scanVolunteerFaceAttendance({
    user: { id: 'SYNTH-OPERATOR', role: 'SENIOR' }, params: { sessionId: 'SYNTH-SESSION' }, body: {},
    files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
  } as any, missingLease as any);
  assert.equal(missingLease.statusCode, 503, 'legacy roster scanning stays disabled even when invoked directly');
  assert.equal(missingLease.body.code, 'LEGACY_1_TO_N_SCAN_DISABLED');

  const originals = {
    authorized: attendanceController.getAuthorizedCadetIds,
    userFindFirst: prisma.user.findFirst,
    consentFindFirst: prisma.biometricConsent.findFirst,
    enrollmentFindUnique: prisma.biometricEnrollment.findUnique,
    transaction: prisma.$transaction,
  };
  try {
    let databaseCalls = 0;
    (attendanceController as any).getAuthorizedCadetIds = async () => { databaseCalls += 1; return ['SYNTH-CADET']; };
    (prisma.user as any).findFirst = async () => { databaseCalls += 1; return { id: 'SYNTH-CADET', fullName: 'Synthetic Cadet' }; };
    (prisma.biometricConsent as any).findFirst = async () => { databaseCalls += 1; return null; };
    (prisma.biometricEnrollment as any).findUnique = async () => { databaseCalls += 1; return null; };
    (prisma as any).$transaction = async () => { databaseCalls += 1; throw new Error('transaction must remain unreachable'); };
    const providerBlocked = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-OPERATOR', role: 'SENIOR', fullName: 'Synthetic Operator' },
      body: { cadetId: 'SYNTH-CADET' },
      files: Array.from({ length: 5 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, providerBlocked as any);
    assert.equal(providerBlocked.statusCode, 503);
    assert.equal(providerBlocked.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    assert.equal(databaseCalls, 0, 'unpublished 1:N policy and uncleared provider must block before Prisma access');

    const existingCadetTemplate = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-OPERATOR', role: 'SENIOR', fullName: 'Synthetic Operator' },
      body: { cadetId: 'SYNTH-CADET' },
      files: Array.from({ length: 5 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, existingCadetTemplate as any);
    assert.equal(existingCadetTemplate.statusCode, 503);
    assert.equal(existingCadetTemplate.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    assert.equal(databaseCalls, 0, 'existing templates cannot be touched while enrollment is gated');
  } finally {
    (attendanceController as any).getAuthorizedCadetIds = originals.authorized;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.biometricConsent as any).findFirst = originals.consentFindFirst;
    (prisma.biometricEnrollment as any).findUnique = originals.enrollmentFindUnique;
    (prisma as any).$transaction = originals.transaction;
  }

  console.log('[PASS] MOCK 2-of-3 consensus rejects split, single, and non-match votes.');
  console.log('[PASS] MOCK SFace 1:N metadata round-trips through AES-256-GCM without exposing plaintext.');
  console.log('[PASS] Authorization denies cadet scanning/enrollment; unpublished 1:N policy and uncleared provider fail closed before Prisma access.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
