import assert from 'node:assert/strict';
import { getLocalFaceReadiness } from '../services/localFaceService.client';

const baseEnv: Record<string, string> = {
  NODE_ENV: 'development', BIOMETRICS_ENABLED: 'true', BIOMETRIC_LOCAL_VOLUNTEER_MODE: 'true',
  FACE_SERVICE_URL: 'http://127.0.0.1:8765', FACE_SERVICE_SECRET: 'x'.repeat(40),
};

async function run() {
  assert.equal((await getLocalFaceReadiness({ ...baseEnv, BIOMETRICS_ENABLED: 'false' })).reason, 'FLAG_OFF');
  assert.equal((await getLocalFaceReadiness({ ...baseEnv, RENDER: 'true' })).reason, 'HOSTED_RUNTIME_BLOCKED');
  assert.equal((await getLocalFaceReadiness({ ...baseEnv, FACE_SERVICE_URL: 'https://example.invalid' })).reason, 'SERVICE_CONFIG_INVALID');
  assert.equal((await getLocalFaceReadiness(baseEnv, async () => { throw new Error('offline'); })).reason, 'FACE_SERVICE_UNREACHABLE');
  const missing = await getLocalFaceReadiness(baseEnv, async () => new Response(JSON.stringify({ model_artifacts_cleared: false, model_ready: false })));
  assert.equal(missing.reason, 'MODEL_ARTIFACTS_NOT_CLEARED');
  const modelMissing = await getLocalFaceReadiness(baseEnv, async () => new Response(JSON.stringify({ model_artifacts_cleared: true, model_ready: false })));
  assert.equal(modelMissing.reason, 'MODEL_MISSING');
  const blinkMissing = await getLocalFaceReadiness(baseEnv, async () => new Response(JSON.stringify({ model_artifacts_cleared: true, model_ready: true, active_liveness_ready: false })));
  assert.equal(blinkMissing.reason, 'ACTIVE_LIVENESS_UNAVAILABLE');
  const ready = await getLocalFaceReadiness(baseEnv, async () => new Response(JSON.stringify({ model_artifacts_cleared: true, model_ready: true })));
  assert.deepEqual(ready, { localVolunteerEnabled: true, serviceReachable: true, modelReady: true, reason: 'READY' });
  console.log('PASS local face readiness gate diagnostics');
}

void run();
