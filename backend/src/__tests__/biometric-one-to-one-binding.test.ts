import './test-isolation-guard';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { BiometricVerificationBinding, matchesBiometricVerificationBinding } from '../controllers/attendance.controller';

const encrypted = 'nccbio:v1:synthetic-encrypted-template';
const binding: BiometricVerificationBinding = {
  cadetId: 'SYNTH-CADET',
  enrollmentId: 'ENROLLMENT-1',
  consentGrantId: 'CONSENT-1',
  encryptedTemplateSha256: createHash('sha256').update(encrypted, 'utf8').digest('hex'),
  purpose: 'ATTENDANCE_1_TO_1',
};
const current = { id: 'ENROLLMENT-1', cadetId: 'SYNTH-CADET', consentGrantId: 'CONSENT-1', encryptedTemplate: encrypted };

assert.equal(matchesBiometricVerificationBinding(binding, current), true);
assert.equal(matchesBiometricVerificationBinding(binding, { ...current, id: 'RE-ENROLLMENT-2' }), false, 're-enrollment invalidates the in-flight proof');
assert.equal(matchesBiometricVerificationBinding(binding, { ...current, consentGrantId: 'NEW-CONSENT' }), false, 'consent replacement invalidates the in-flight proof');
assert.equal(matchesBiometricVerificationBinding(binding, { ...current, encryptedTemplate: 'changed-ciphertext' }), false, 'template rotation invalidates the in-flight proof');
assert.equal(matchesBiometricVerificationBinding(binding, { ...current, cadetId: 'OTHER-CADET' }), false);
assert.equal(matchesBiometricVerificationBinding(binding, { ...current, encryptedTemplate: null }), false);

const sfaceBinding: BiometricVerificationBinding = {
  ...binding,
  purpose: 'ATTENDANCE_1_TO_N',
  providerId: 'local-yunet-sface-minifasnet',
  modelName: 'opencv-yunet-sface-dual-minifasnet',
  modelVersion: 'pinned-sface-artifact-version',
  descriptorFormat: 'sface-float32-128-v1',
  policyVersion: '2026.12.v2',
  policyTextHash: '1'.repeat(64),
};
assert.equal(matchesBiometricVerificationBinding(sfaceBinding, { ...current, providerId: 'local-yunet-sface-minifasnet' }), true);
assert.equal(matchesBiometricVerificationBinding(sfaceBinding, { ...current, providerId: 'local-faceapi-minifasnet' }), false,
  'changing the enrollment provider invalidates an in-flight SFace proof');

console.log('[PASS] Exact enrollment, consent, selected-cadet, and encrypted-template fingerprint binding rejects stale verification proofs.');
