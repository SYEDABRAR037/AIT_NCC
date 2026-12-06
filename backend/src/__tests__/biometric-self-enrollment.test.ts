import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import * as attendanceController from '../controllers/attendance.controller';
import * as faceService from '../services/localFaceService.client';
import { buildBiometricPayload, encryptBiometricPayload, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { analyzeVolunteerEnrollmentSample, enrollVolunteerFace } from '../controllers/biometricVolunteer.controller';
import { withdrawBiometricConsentAndEnrollment } from '../controllers/biometricConsent.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const envKeys = ['NODE_ENV', 'BIOMETRICS_ENABLED', 'BIOMETRIC_LOCAL_VOLUNTEER_MODE', 'ENROLL_SAMPLE_COUNT',
    'BIOMETRIC_ENCRYPTION_KEYS', 'BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID', 'BIOMETRIC_MODEL_NAME',
    'BIOMETRIC_MODEL_VERSION', 'BIOMETRIC_CONSENT_POLICY_VERSION', 'ENROLL_DUPLICATE_MIN'] as const;
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originals = {
    userFindFirst: prisma.user.findFirst,
    consentFindFirst: prisma.biometricConsent.findFirst,
    transaction: prisma.$transaction,
    postFrame: faceService.postFrame,
    getAuthorizedCadetIds: attendanceController.getAuthorizedCadetIds,
  };
  const syntheticKey = Buffer.alloc(32, 23);
  const testKeyring = { activeKeyId: 'synthetic-test-key', keys: { 'synthetic-test-key': syntheticKey } };
  const descriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
  const syntheticConsent = {
    id: 'SYNTH-CONSENT-1', subjectCadetId: 'SYNTH-CADET-1', purpose: 'ATTENDANCE_1_TO_1',
    providerType: 'SUBJECT', policyVersion: 'synthetic-policy', consentedAt: new Date('2026-12-06T00:00:00Z'), revokedAt: null,
  };

  try {
    process.env.NODE_ENV = 'development';
    process.env.BIOMETRICS_ENABLED = 'true';
    process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE = 'true';
    process.env.ENROLL_SAMPLE_COUNT = '3';
    process.env.BIOMETRIC_ENCRYPTION_KEYS = JSON.stringify({ 'synthetic-test-key': syntheticKey.toString('base64') });
    process.env.BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID = 'synthetic-test-key';
    process.env.BIOMETRIC_MODEL_NAME = 'synthetic-model';
    process.env.BIOMETRIC_MODEL_VERSION = 'synthetic-version';
    process.env.BIOMETRIC_CONSENT_POLICY_VERSION = 'synthetic-policy';

    (attendanceController as any).getAuthorizedCadetIds = async () => { throw new Error('CADET_SELF_SCOPE_LOOKUP_SHOULD_NOT_RUN'); };

    const forgedTarget = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-CADET-1', role: 'CADET', fullName: 'Synthetic Cadet' },
      body: { cadetId: 'SYNTH-CADET-2' },
      files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, forgedTarget as any);
    assert.equal(forgedTarget.statusCode, 403);
    assert.equal(forgedTarget.body.code, 'BIOMETRIC_SUBJECT_MISMATCH');
    const forgedAnalysisTarget = response();
    await analyzeVolunteerEnrollmentSample({
      user: { id: 'SYNTH-CADET-1', role: 'CADET', fullName: 'Synthetic Cadet' },
      body: { cadetId: 'SYNTH-CADET-2' },
      file: { buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 },
    } as any, forgedAnalysisTarget as any);
    assert.equal(forgedAnalysisTarget.statusCode, 403);
    assert.equal(forgedAnalysisTarget.body.code, 'BIOMETRIC_SUBJECT_MISMATCH');
    console.log('[PASS] MOCK: a cadet cannot submit enrollment for a different cadet ID.');

    (prisma.user as any).findFirst = async () => ({ id: 'SYNTH-CADET-1', fullName: 'Synthetic Cadet' });
    (prisma.biometricConsent as any).findFirst = async () => null;
    const noConsent = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-CADET-1', role: 'CADET', fullName: 'Synthetic Cadet' }, body: {},
      files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, noConsent as any);
    assert.equal(noConsent.statusCode, 409);
    assert.equal(noConsent.body.code, 'ACTIVE_SUBJECT_CONSENT_REQUIRED');
    console.log('[PASS] MOCK: self-enrollment is blocked unless the authenticated cadet has active subject consent.');

    (prisma.biometricConsent as any).findFirst = async () => syntheticConsent;
    const payload = buildBiometricPayload(descriptor, 'SYNTH-CADET-2', { id: 'SYNTH-CADET-2', role: 'SENIOR' }, {
      modelName: 'synthetic-model', modelVersion: 'synthetic-version', consentPolicyVersion: 'synthetic-policy',
    }, SFACE_DESCRIPTOR_FORMAT);
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = { purpose: syntheticConsent.purpose, policyVersion: syntheticConsent.policyVersion,
      consentedAt: syntheticConsent.consentedAt.toISOString(), subjectId: 'SYNTH-CADET-2',
      recordedById: 'SYNTH-CADET-2', recordedByRole: 'CADET' };
    const existingEncryptedTemplate = encryptBiometricPayload(payload, 'SYNTH-CADET-2', testKeyring);
    (faceService as any).postFrame = async () => ({ verdict: 'MATCH', embedding: descriptor, quality_score: 0.95, pose: 'FRONT' });
    let templateWrites = 0;
    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
      user: { findFirst: async () => ({ id: 'SYNTH-CADET-1' }) },
      biometricConsent: { findFirst: async () => ({ id: syntheticConsent.id }) },
      biometricTemplate: {
        findMany: async () => [{ cadetId: 'SYNTH-CADET-2', descriptor: existingEncryptedTemplate }],
        upsert: async () => { templateWrites += 1; },
      },
      biometricEnrollment: { upsert: async () => { templateWrites += 1; } },
      auditLog: { create: async () => { templateWrites += 1; } },
    });
    const duplicate = response();
    await enrollVolunteerFace({
      user: { id: 'SYNTH-CADET-1', role: 'CADET', fullName: 'Synthetic Cadet' }, body: {},
      files: Array.from({ length: 3 }, () => ({ buffer: Buffer.from('synthetic'), mimetype: 'image/jpeg', size: 9 })),
    } as any, duplicate as any);
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.body.code, 'POSSIBLE_DUPLICATE_FACE');
    assert.equal(templateWrites, 0, 'duplicate detection must happen before writes');
    console.log('[PASS] MOCK: an embedding matching another protected synthetic template is rejected before persistence.');

    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
      biometricConsent: { updateMany: async () => ({ count: 1 }) },
      biometricEnrollment: { findUnique: async () => ({ cadetId: 'SYNTH-CADET-1' }), update: async () => ({}) },
      biometricTemplate: { deleteMany: async ({ where }: any) => { assert.equal(where.cadetId, 'SYNTH-CADET-1'); return { count: 1 }; } },
      auditLog: { create: async () => ({}) },
    });
    const withdrawn = response();
    await withdrawBiometricConsentAndEnrollment({
      user: { id: 'SYNTH-CADET-1', role: 'CADET', fullName: 'Synthetic Cadet' }, body: { reason: 'Synthetic test withdrawal' },
    } as any, withdrawn as any);
    assert.equal(withdrawn.statusCode, 200);
    assert.equal(withdrawn.body.deletedTemplates, 1);
    assert.equal(withdrawn.body.enrollmentStatus, 'REVOKED');
    console.log('[PASS] MOCK: subject withdrawal revokes consent and deletes the cadet template in one transaction.');
  } finally {
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.biometricConsent as any).findFirst = originals.consentFindFirst;
    (prisma as any).$transaction = originals.transaction;
    (faceService as any).postFrame = originals.postFrame;
    (attendanceController as any).getAuthorizedCadetIds = originals.getAuthorizedCadetIds;
    for (const key of envKeys) {
      const value = previousEnv[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
