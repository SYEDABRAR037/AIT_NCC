import assert from 'node:assert/strict';
import { SFACE_DESCRIPTOR_FORMAT, buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload, isBiometricPayloadCompatible } from '../services/biometricCrypto.service';
import {
  BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
} from '../services/biometricConsentPolicy.service';
import { SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID } from '../services/sfaceRecognition.service';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';

/**
 * This file records the SFace full-schema fixture contract and
 * temporarily flipped the unpublished 1:N policy/provider flags. A positive
 * database route test is intentionally not run while those release gates are
 * closed. No database or model is accessed here.
 */
async function run(): Promise<void> {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(BIOMETRIC_1_TO_N_POLICY_PUBLISHED, false, 'the published-policy gate remains closed');
  assert.notEqual(process.env.BIOMETRICS_ENABLED, 'true');
  assert.notEqual(process.env.FACE_MODEL_ARTIFACTS_CLEARED, 'true');
  assert.notEqual(process.env.PAD_MODEL_ARTIFACTS_CLEARED, 'true');

  const descriptor = [1, ...new Array(127).fill(0)];
  const payload = buildBiometricPayload(descriptor, 'SYNTHETIC-SFACE-CADET', {
    id: 'SYNTHETIC-SFACE-CADET', role: 'CADET',
  }, {
    modelName: SFACE_MODEL_NAME,
    modelVersion: SFACE_MODEL_VERSION,
    consentPolicyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
  }, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
  payload.captureStatus = 'SERVER_VERIFIED';
  payload.consent = {
    purpose: 'ATTENDANCE_1_TO_N', policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
    consentedAt: new Date(0).toISOString(), subjectId: 'SYNTHETIC-SFACE-CADET',
    recordedById: 'SYNTHETIC-SFACE-CADET', recordedByRole: 'CADET',
  };
  const key = Buffer.alloc(32, 19);
  const envelope = encryptBiometricPayload(payload, 'SYNTHETIC-SFACE-CADET', { activeKeyId: 'synthetic', keys: { synthetic: key } });
  const restored = decryptBiometricPayload(envelope, 'SYNTHETIC-SFACE-CADET', { activeKeyId: 'synthetic', keys: { synthetic: key } });
  assert.equal(SFACE_PROVIDER_ID, 'local-yunet-sface-minifasnet');
  assert.equal(restored.modelName, SFACE_MODEL_NAME);
  assert.equal(restored.modelVersion, SFACE_MODEL_VERSION);
  assert.equal(restored.descriptorFormat, SFACE_DESCRIPTOR_FORMAT);
  assert.equal(restored.consent.purpose, 'ATTENDANCE_1_TO_N');
  assert.equal(restored.captureStatus, 'SERVER_VERIFIED');
  assert.equal(isBiometricPayloadCompatible(restored, { modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION }), true);
  assert.equal(envelope.includes('SYNTHETIC-SFACE-CADET'), false);

  const response: any = { statusCode: 200, body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  let nextCalled = false;
  denyUnclearedBiometricProvider({} as any, response, (() => { nextCalled = true; }) as any);
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
  assert.equal(nextCalled, false);
  console.log('[PASS MOCKED FIXTURE] SFace 1:N provider/model/version/descriptor/capture metadata round-trips encrypted.');
  console.log('[SKIP FULL-SCHEMA PERSISTENCE] Policy and provider gates remain closed; no disposable PostgreSQL was used and no gate was changed.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
