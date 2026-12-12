import assert from 'node:assert/strict';
import { getSFaceEnrollmentReadiness } from '../controllers/biometricEnrollmentReadiness.controller';
import {
  BIOMETRIC_1_TO_N_POLICY_HASH,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
} from '../services/biometricConsentPolicy.service';
import {
  BiometricKeyring,
  BiometricPayload,
  SFACE_DESCRIPTOR_FORMAT,
  decryptBiometricPayload,
  encryptBiometricPayload,
} from '../services/biometricCrypto.service';
import {
  buildSFaceReadinessCadetWhere,
  evaluateSFaceEnrollmentStatus,
} from '../services/biometricEnrollmentReadiness.service';
import {
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
} from '../services/sfaceRecognition.service';

const cadetId = 'synthetic-cadet-1';
const consentedAt = new Date('2026-12-10T10:00:00.000Z');
const keyring: BiometricKeyring = { activeKeyId: 'test-key', keys: { 'test-key': Buffer.alloc(32, 7) } };
const descriptor = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);

function makeConsent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'synthetic-consent-1',
    subjectCadetId: cadetId,
    purpose: 'ATTENDANCE_1_TO_N',
    providerType: 'SUBJECT',
    policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH,
    consentedAt,
    revokedAt: null,
    ...overrides,
  };
}

function makeEnrollment(consent: ReturnType<typeof makeConsent>, overrides: Record<string, unknown> = {}) {
  const payload: BiometricPayload = {
    descriptor: [...descriptor],
    modelName: SFACE_MODEL_NAME,
    modelVersion: SFACE_MODEL_VERSION,
    descriptorFormat: SFACE_DESCRIPTOR_FORMAT,
    captureStatus: 'SERVER_VERIFIED',
    consent: {
      purpose: 'ATTENDANCE_1_TO_N',
      policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      consentedAt: consentedAt.toISOString(),
      subjectId: cadetId,
      recordedById: cadetId,
      recordedByRole: 'CADET',
    },
  };
  return {
    id: 'synthetic-enrollment-1',
    cadetId,
    consentGrantId: consent.id,
    status: 'ENROLLED',
    providerId: SFACE_PROVIDER_ID,
    enrolledAt: new Date('2026-12-10T10:05:00.000Z'),
    revokedAt: null,
    encryptedTemplate: encryptBiometricPayload(payload, cadetId, keyring),
    ...overrides,
  };
}

function status(enrollment: any, consent: any, providerCleared = true, ring: BiometricKeyring | null = keyring) {
  return evaluateSFaceEnrollmentStatus({ cadetId, enrollment, latestConsent: consent, keyring: ring, providerCleared });
}

const currentConsent = makeConsent();
const validEnrollment = makeEnrollment(currentConsent);

assert.equal(status(validEnrollment, currentConsent, true), 'ENROLLED', 'only the current server-verified SFace enrollment is eligible');
assert.equal(status(validEnrollment, currentConsent, false), 'PROVIDER_NOT_CLEARED', 'valid enrollment is not presented as ready while provider clearance is closed');
assert.equal(status(validEnrollment, null), 'CONSENT_REQUIRED');
assert.equal(status(validEnrollment, makeConsent({ revokedAt: new Date() })), 'CONSENT_REVOKED');
assert.equal(status(validEnrollment, makeConsent({ purpose: 'ATTENDANCE_1_TO_1' })), 'CONSENT_REQUIRED');
assert.equal(status(validEnrollment, makeConsent({ policyVersion: 'old-policy' })), 'CONSENT_REQUIRED', 'stale policy grants cannot make enrollment eligible');
assert.equal(status(null, currentConsent), 'NOT_ENROLLED');
assert.equal(status(makeEnrollment(currentConsent, { status: 'REVOKED', revokedAt: new Date() }), currentConsent), 'NOT_ENROLLED');
assert.equal(status(makeEnrollment(currentConsent, { providerId: 'legacy-face-api' }), currentConsent), 'ENROLLMENT_UNAVAILABLE');
assert.equal(status(makeEnrollment(currentConsent, { consentGrantId: 'old-consent' }), currentConsent), 'ENROLLMENT_UNAVAILABLE');
assert.equal(status(makeEnrollment(currentConsent, { enrolledAt: null }), currentConsent), 'ENROLLMENT_UNAVAILABLE');
assert.equal(status(makeEnrollment(currentConsent, { enrolledAt: new Date('2026-12-10T09:59:59.000Z') }), currentConsent), 'ENROLLMENT_UNAVAILABLE', 'an enrollment predating its current consent is stale');
assert.equal(status(makeEnrollment(currentConsent, { encryptedTemplate: 'not-an-encrypted-template' }), currentConsent), 'ENROLLMENT_UNAVAILABLE');
const oldModelPayload = decryptBiometricPayload(validEnrollment.encryptedTemplate, cadetId, keyring);
oldModelPayload.modelVersion = 'old-sface-version';
const oldModelEnrollment = makeEnrollment(currentConsent, { encryptedTemplate: encryptBiometricPayload(oldModelPayload, cadetId, keyring) });
oldModelPayload.descriptor.fill(0);
assert.equal(status(oldModelEnrollment, currentConsent), 'ENROLLMENT_UNAVAILABLE', 'stale SFace model versions are not eligible');
assert.equal(status(makeEnrollment(currentConsent, { encryptedTemplate: encryptBiometricPayload({
  descriptor: [...descriptor], modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION,
  descriptorFormat: 'face-api-float32-128-v1', captureStatus: 'SERVER_VERIFIED',
  consent: { purpose: 'ATTENDANCE_1_TO_N', policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    consentedAt: consentedAt.toISOString(), subjectId: cadetId, recordedById: cadetId, recordedByRole: 'CADET' },
}, cadetId, keyring) }), currentConsent), 'ENROLLMENT_UNAVAILABLE', 'FaceAPI descriptors are not SFace enrollments');
assert.equal(status(validEnrollment, currentConsent, true, null), 'ENROLLMENT_UNAVAILABLE', 'missing encryption keys fail closed');

const seniorWhere = buildSFaceReadinessCadetWhere(['senior-assigned-cadet']);
assert.deepEqual(seniorWhere.id, { in: ['senior-assigned-cadet'] });
assert.deepEqual(seniorWhere.status, { in: ['APPROVED', 'ACTIVE'] });
const platoonWhere = buildSFaceReadinessCadetWhere(['platoon-cadet-a', 'platoon-cadet-b']);
assert.deepEqual(platoonWhere.id, { in: ['platoon-cadet-a', 'platoon-cadet-b'] });
assert.deepEqual(buildSFaceReadinessCadetWhere([]).id, { in: [] }, 'empty assignments never widen to all cadets');
assert.equal(buildSFaceReadinessCadetWhere(null).id, undefined, 'only existing unrestricted admin scope omits the ID filter');

async function verifyAuthorizationFailure() {
  let forbiddenStatus = 0;
  let forbiddenBody: any;
  await getSFaceEnrollmentReadiness({ user: { id: 'synthetic-user', role: 'CADET' } } as any, {
    status(code: number) { forbiddenStatus = code; return this; },
    json(body: unknown) { forbiddenBody = body; return this; },
  } as any);
  assert.equal(forbiddenStatus, 403);
  assert.equal(forbiddenBody.code, 'BIOMETRIC_STATUS_FORBIDDEN', 'non-operator roles cannot inspect readiness');
  console.log('[PASS] SFace enrollment readiness validates current 1:N consent, encrypted model metadata, lifecycle, and provider clearance.');
  console.log('[PASS] Readiness query preserves Senior, Platoon Senior, and existing admin scopes without exposing biometric payloads.');
  console.log('[PASS] Non-operator readiness access is rejected.');
}

verifyAuthorizationFailure().catch((error) => { console.error(error); process.exitCode = 1; });
