import './test-isolation-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  BIOMETRIC_1_TO_N_POLICY_HASH,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
} from '../services/biometricConsentPolicy.service';
import {
  buildBiometricPayload,
  encryptBiometricPayload,
  SFACE_DESCRIPTOR_FORMAT,
} from '../services/biometricCrypto.service';
import { FACE_API_MODEL_NAME, FACE_API_MODEL_VERSION, FACE_API_PROVIDER_ID } from '../services/legacyFaceApiMetadata.service';
import { loadSFaceRosterTemplates } from '../services/biometricSFaceRosterTemplates.service';
import { persistSFaceEnrollmentInTransaction } from '../services/biometricEnrollmentPersistence.service';
import { parseSFaceEnrollmentFrameResult, isLocalSFaceServiceReady } from '../services/localFaceService.client';
import {
  evaluateParsedRosterIdentificationConsensus,
  parseRosterFrameDecision,
} from '../services/biometricRosterIdentification.service';
import {
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
  SFACE_ENROLLMENT_SAMPLE_MIN,
} from '../services/sfaceRecognition.service';

const testRoot = path.resolve(__dirname, '../..');
const vector = (axis = 0): number[] => Array.from({ length: 128 }, (_, index) => index === axis ? 1 : 0);
const keyring = { activeKeyId: 'synthetic-key', keys: { 'synthetic-key': Buffer.alloc(32, 31) } };

function enrollment(cadetId: string, options: {
  providerId?: string;
  modelName?: string;
  modelVersion?: string;
  descriptorFormat?: string;
  purpose?: string;
  policyTextHash?: string;
  revokedAt?: Date | null;
} = {}) {
  const consentedAt = new Date('2026-12-10T10:00:00.000Z');
  const payload = buildBiometricPayload(vector(), cadetId, { id: cadetId, role: 'CADET' }, {
    modelName: options.modelName || SFACE_MODEL_NAME,
    modelVersion: options.modelVersion || SFACE_MODEL_VERSION,
    consentPolicyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
  }, options.descriptorFormat || SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
  payload.captureStatus = 'SERVER_VERIFIED';
  payload.consent = {
    subjectId: cadetId,
    purpose: options.purpose || 'ATTENDANCE_1_TO_N',
    policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    consentedAt: consentedAt.toISOString(),
    recordedById: cadetId,
    recordedByRole: 'CADET',
  };
  const encryptedTemplate = encryptBiometricPayload(payload, cadetId, keyring);
  const consentGrantId = `CONSENT-${cadetId}`;
  return {
    id: `ENROLLMENT-${cadetId}`,
    cadetId,
    consentGrantId,
    encryptedTemplate,
    providerId: options.providerId || SFACE_PROVIDER_ID,
    status: 'ENROLLED',
    revokedAt: null,
    consent: {
      id: consentGrantId,
      subjectCadetId: cadetId,
      purpose: options.purpose || 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT',
      policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: options.policyTextHash || BIOMETRIC_1_TO_N_POLICY_HASH,
      consentedAt,
      revokedAt: options.revokedAt || null,
    },
  };
}

async function run(): Promise<void> {
  assert.equal(SFACE_PROVIDER_ID, 'local-yunet-sface-minifasnet');
  assert.equal(SFACE_DESCRIPTOR_FORMAT, 'sface-float32-128-v1');
  assert.match(SFACE_MODEL_VERSION, /yunet-2023mar-sha256-/);
  assert.match(SFACE_MODEL_VERSION, /sface-2021dec-sha256-/);
  assert.match(SFACE_MODEL_VERSION, /minifasnet-v2-sha256-/);
  assert.match(SFACE_MODEL_VERSION, /minifasnet-v1se-sha256-/);
  assert.equal(SFACE_ENROLLMENT_SAMPLE_MIN, 0.60);

  const pythonIdentity = readFileSync(path.resolve(testRoot, '../face-service/app/model_identity.py'), 'utf8');
  const lifecycleSource = readFileSync(path.resolve(testRoot, 'src/controllers/attendanceLifecycle.controller.ts'), 'utf8');
  const consentControllerSource = readFileSync(path.resolve(testRoot, 'src/controllers/biometricConsent.controller.ts'), 'utf8');
  for (const artifactHash of [
    '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    'a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51',
    '59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d',
  ]) assert.ok(SFACE_MODEL_VERSION.includes(artifactHash));
  for (const artifactHash of [
    '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    'a367b68e954984687a6c6949d082dbf723d9ec3ac87d66d8e63c86b59c311a51',
    '59bac461565dcbb3f147230ab25c4dd2f0fa994adf135a27fcece6108ffcce2d',
  ]) assert.ok(pythonIdentity.includes(artifactHash));
  assert.match(pythonIdentity, /SFACE_PROVIDER_ID = "local-yunet-sface-minifasnet"/);
  assert.match(pythonIdentity, /SFACE_MODEL_NAME = "opencv-yunet-sface-dual-minifasnet"/);
  assert.match(pythonIdentity, /SFACE_DESCRIPTOR_FORMAT = "sface-float32-128-v1"/);
  assert.match(lifecycleSource, /localRosterBiometric:\s*\{\s*available:\s*localSFaceServiceReady\s*\}/);
  assert.match(lifecycleSource, /BIOMETRIC_1_TO_N_POLICY_PUBLISHED\s*&&\s*await isLocalSFaceServiceReady\(\)/,
    'session readiness must not initialize models while the 1:N policy is unpublished');
  assert.match(consentControllerSource, /oneToN\s*\?\s*isLocalSFaceServiceReady\(\)\s*:\s*isLocalFaceServiceReady\(\)/,
    'the 1:N policy notice must report only SFace readiness');
  assert.match(consentControllerSource, /\(!oneToN\s*\|\|\s*BIOMETRIC_1_TO_N_POLICY_PUBLISHED\)/,
    'the 1:N policy notice must not initialize models while unpublished');

  const valid = parseSFaceEnrollmentFrameResult({
    verdict: 'MATCH', provider_id: SFACE_PROVIDER_ID, model_name: SFACE_MODEL_NAME,
    model_version: SFACE_MODEL_VERSION, descriptor_format: SFACE_DESCRIPTOR_FORMAT,
    embedding: vector(), quality_score: 0.9, liveness_score: 0.95,
  });
  assert.equal(valid.descriptor.length, 128);
  assert.equal(valid.qualityScore, 0.9);
  assert.throws(() => parseSFaceEnrollmentFrameResult({
    verdict: 'MATCH', provider_id: FACE_API_PROVIDER_ID, model_name: FACE_API_MODEL_NAME,
    model_version: FACE_API_MODEL_VERSION, descriptor_format: 'face-api-float32-128-v1',
    embedding: vector(), quality_score: 0.9, liveness_score: 0.95,
  }), /SFACE_ENROLLMENT_RESPONSE_INVALID/);
  assert.throws(() => parseSFaceEnrollmentFrameResult({
    verdict: 'LIVENESS_FAILED', provider_id: SFACE_PROVIDER_ID, model_name: SFACE_MODEL_NAME,
    model_version: SFACE_MODEL_VERSION, descriptor_format: SFACE_DESCRIPTOR_FORMAT,
    embedding: null, quality_score: null, liveness_score: 0.1,
  }), /SPOOF_SUSPECTED/);
  assert.throws(() => parseSFaceEnrollmentFrameResult({
    verdict: 'MATCH', provider_id: SFACE_PROVIDER_ID, model_name: SFACE_MODEL_NAME,
    model_version: SFACE_MODEL_VERSION, descriptor_format: SFACE_DESCRIPTOR_FORMAT,
    embedding: [...vector().slice(0, 127), Number.NaN], quality_score: 0.9, liveness_score: 0.95,
  }), /SFACE_ENROLLMENT_RESPONSE_INVALID/);

  const eligibleRows = [
    enrollment('SYNTH-SFACE'),
    enrollment('SYNTH-FACEAPI', {
      providerId: FACE_API_PROVIDER_ID,
      modelName: FACE_API_MODEL_NAME,
      modelVersion: FACE_API_MODEL_VERSION,
      descriptorFormat: 'face-api-float32-128-v1',
    }),
    enrollment('SYNTH-WRONG-PURPOSE', { purpose: 'ATTENDANCE_1_TO_1' }),
    enrollment('SYNTH-WRONG-HASH', { policyTextHash: '0'.repeat(64) }),
    enrollment('SYNTH-REVOKED', { revokedAt: new Date() }),
  ];
  let requestedIds: string[] = [];
  let userWhere: any;
  let enrollmentWhere: any;
  const db = {
    user: { async findMany(query: any) {
      userWhere = query.where;
      requestedIds = query.where.id.in;
      return [{ id: 'SYNTH-SFACE' }, { id: 'SYNTH-FACEAPI' }, { id: 'SYNTH-WRONG-PURPOSE' }, { id: 'SYNTH-WRONG-HASH' }, { id: 'SYNTH-REVOKED' }];
    } },
    biometricEnrollment: { async findMany(query: any) {
      enrollmentWhere = query.where;
      return eligibleRows;
    } },
  };
  const loaded = await loadSFaceRosterTemplates(db, ['SYNTH-SFACE', 'OUT-OF-SCOPE'], keyring);
  assert.deepEqual(requestedIds, ['SYNTH-SFACE', 'OUT-OF-SCOPE']);
  assert.deepEqual(userWhere.status.in, ['APPROVED', 'ACTIVE'],
    'SFace gallery candidates must follow the same approved/active status scope as the canonical attendance roster');
  assert.deepEqual(enrollmentWhere.cadetId.in, [
    'SYNTH-SFACE', 'SYNTH-FACEAPI', 'SYNTH-WRONG-PURPOSE', 'SYNTH-WRONG-HASH', 'SYNTH-REVOKED',
  ]);
  assert.equal(enrollmentWhere.providerId, SFACE_PROVIDER_ID);
  assert.equal(enrollmentWhere.consent.is.purpose, 'ATTENDANCE_1_TO_N');
  assert.equal(enrollmentWhere.consent.is.policyVersion, BIOMETRIC_1_TO_N_POLICY_VERSION);
  assert.equal(enrollmentWhere.consent.is.policyTextHash, BIOMETRIC_1_TO_N_POLICY_HASH);
  assert.equal(loaded.candidateEnrollmentCount, eligibleRows.length);
  assert.deepEqual(loaded.enrollments.map((row) => row.cadetId), ['SYNTH-SFACE']);
  assert.deepEqual(loaded.templates.map((row) => row.cadetId), ['SYNTH-SFACE']);
  assert.equal(loaded.bindingByCadet.get('SYNTH-SFACE')?.providerId, SFACE_PROVIDER_ID);
  assert.equal(loaded.bindingByCadet.get('SYNTH-SFACE')?.descriptorFormat, SFACE_DESCRIPTOR_FORMAT);
  assert.equal(loaded.bindingByCadet.get('SYNTH-SFACE')?.policyTextHash, BIOMETRIC_1_TO_N_POLICY_HASH);
  loaded.templates.forEach((row) => row.descriptor.fill(0));

  const persisted = enrollment('SYNTH-PERSISTED');
  const writes: any = {};
  let lockQueries = 0;
  const tx = {
    async $queryRaw() { lockQueries += 1; return [{ id: 'SYNTH-PERSISTED' }]; },
    user: { async findFirst() { return { id: 'SYNTH-PERSISTED' }; } },
    biometricConsent: { async findFirst(query: any) {
      assert.equal(query.where.id, persisted.consentGrantId);
      assert.equal(query.where.policyTextHash, BIOMETRIC_1_TO_N_POLICY_HASH);
      return { id: persisted.consentGrantId };
    } },
    biometricEnrollment: {
      async findUnique() { return null; },
      async upsert(query: any) { writes.enrollment = query; },
    },
    biometricTemplate: { async upsert(query: any) { writes.template = query; } },
    auditLog: { async create(query: any) { writes.audit = query; } },
  };
  await persistSFaceEnrollmentInTransaction(tx as any, {
    cadetId: 'SYNTH-PERSISTED', consentGrantId: persisted.consentGrantId,
    actor: { id: 'SYNTH-PERSISTED', role: 'CADET', fullName: 'Synthetic Subject' },
    encryptedTemplate: persisted.encryptedTemplate, qualityScore: 0.91,
    enrolledAt: new Date('2026-12-11T10:00:00.000Z'),
    auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT',
  });
  assert.equal(lockQueries, 3, 'the shared User/enrollment/consent lock sequence is used');
  assert.equal(writes.enrollment.create.providerId, SFACE_PROVIDER_ID);
  assert.equal(writes.enrollment.create.encryptedTemplate, persisted.encryptedTemplate);
  assert.equal(writes.template.create.descriptor, persisted.encryptedTemplate);
  assert.equal(writes.template.create.photoSnapshot, null);
  const audit = JSON.parse(writes.audit.data.details);
  assert.equal(audit.providerId, SFACE_PROVIDER_ID);
  assert.equal(audit.modelName, SFACE_MODEL_NAME);
  assert.equal(audit.modelVersion, SFACE_MODEL_VERSION);
  assert.equal(audit.descriptorFormat, SFACE_DESCRIPTOR_FORMAT);
  assert.equal(audit.rawFramesPersisted, false);

  const match = parseRosterFrameDecision({
    verdict: 'MATCH', pad_passed: true, matched_subject: 'SYNTH-SFACE',
    confidence: 0.91, margin: 0.2, quality_score: 0.9, liveness_score: 0.95,
  });
  const noMatch = parseRosterFrameDecision({
    verdict: 'NO_MATCH', pad_passed: true, matched_subject: null,
    confidence: 0.1, margin: 0.01, quality_score: 0.9, liveness_score: 0.9,
  });
  const spoof = parseRosterFrameDecision({
    verdict: 'SPOOF_SUSPECTED', pad_passed: false, matched_subject: null,
    confidence: null, margin: null, quality_score: null, liveness_score: 0.1,
  });
  assert.equal(evaluateParsedRosterIdentificationConsensus([match, match, noMatch]).accepted, true);
  assert.deepEqual(evaluateParsedRosterIdentificationConsensus([match, spoof, match]), {
    accepted: false, votes: 0, confidence: null, reason: 'SPOOF_VETO',
  });
  assert.throws(() => parseRosterFrameDecision({ ...match, pad_passed: false }), /ROSTER_FRAME_RESPONSE_INVALID/);

  const oldEnv = { ...process.env };
  try {
    process.env.NODE_ENV = 'test';
    process.env.BIOMETRICS_ENABLED = 'false';
    process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE = 'false';
    process.env.FACE_MODEL_ARTIFACTS_CLEARED = 'false';
    process.env.PAD_MODEL_ARTIFACTS_CLEARED = 'false';
    const originalFetch = globalThis.fetch;
    let networkCalled = false;
    globalThis.fetch = (async () => { networkCalled = true; throw new Error('must not request readiness while gates are closed'); }) as any;
    try { assert.equal(await isLocalSFaceServiceReady(), false); }
    finally { globalThis.fetch = originalFetch; }
    assert.equal(networkCalled, false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
    for (const [key, value] of Object.entries(oldEnv)) process.env[key] = value;
  }
  console.log('[PASS MOCKED] SFace metadata, encrypted enrollment persistence, exact 1:N roster filters, cross-provider exclusion, two-of-three consensus and whole-scan spoof veto. No model inference or database used.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
