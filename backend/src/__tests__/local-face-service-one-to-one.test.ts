import './test-isolation-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildBiometricPayload, encryptBiometricPayload, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { isLocalFaceServiceReady, parseOneToOneVerificationResult, verifyOneToOne } from '../services/localFaceService.client';

async function run(): Promise<void> {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const key = Buffer.alloc(32, 4);
  const template = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
  const keyring = { activeKeyId: 'test-key', keys: { 'test-key': key } };
  const payload = buildBiometricPayload(template, 'SYNTH-CADET', { id: 'SYNTH-OP', role: 'SENIOR' }, { modelName: 'test-model', modelVersion: 'test-version', consentPolicyVersion: 'test-policy' }, SFACE_DESCRIPTOR_FORMAT);
  payload.captureStatus = 'SERVER_VERIFIED';
  const encrypted = encryptBiometricPayload(payload, 'SYNTH-CADET', keyring);
  try {
    Object.assign(process.env, {
      NODE_ENV: 'development', BIOMETRICS_ENABLED: 'true', BIOMETRIC_LOCAL_VOLUNTEER_MODE: 'true',
      DATABASE_URL: 'postgresql://test@127.0.0.1:5432/ncc_test', DIRECT_URL: 'postgresql://test@127.0.0.1:5432/ncc_test',
      BIOMETRIC_ENCRYPTION_KEYS: JSON.stringify({ 'test-key': key.toString('base64') }), BIOMETRIC_ENCRYPTION_ACTIVE_KEY_ID: 'test-key',
      BIOMETRIC_MODEL_NAME: 'test-model', BIOMETRIC_MODEL_VERSION: 'test-version', BIOMETRIC_CONSENT_POLICY_VERSION: 'test-policy',
      FACE_SERVICE_SECRET: 'x'.repeat(32), FACE_SERVICE_URL: 'http://127.0.0.1:8765',
      FACE_API_MODEL_ARTIFACTS_CLEARED: 'false',
    });
    for (const marker of ['RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'NETLIFY', 'CONTEXT']) delete process.env[marker];
    let requestUrl = '';
    let requestBody: any;
    let fetchCalls = 0;
    globalThis.fetch = (async (input: any, init: any) => {
      fetchCalls += 1;
      requestUrl = String(input); requestBody = JSON.parse(init.body);
      assert.equal(init.headers['x-service-secret'], 'x'.repeat(32));
      return { ok: true, json: async () => ({ results: [
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'NO_MATCH', pad_passed: true, confidence: 0, liveness_score: .9, quality_score: .8 },
      ] }) } as any;
    }) as any;
    const result = await verifyOneToOne('SYNTH-CADET', encrypted, [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]);
    assert.equal(requestUrl, 'http://127.0.0.1:8765/verify-1-to-1');
    assert.deepEqual(requestBody.template, template);
    assert.deepEqual(requestBody.frames, ['YQ==', 'Yg==', 'Yw==']);
    assert.equal(result.results.length, 3);
    assert.equal(requestUrl.includes('/gallery'), false);

    const invalidPayloads = [
      { ...payload, descriptorFormat: 'face-api-float32-128-v1' },
      { ...payload, descriptorFormat: 'unknown-format' },
      { ...payload, modelName: 'wrong-model' },
      { ...payload, modelVersion: 'wrong-version' },
      { ...payload, captureStatus: 'CLIENT_UNATTESTED' as const },
      { ...payload, captureStatus: 'TEST_ONLY' as const },
    ];
    for (const invalidPayload of invalidPayloads) {
      const invalidEnvelope = encryptBiometricPayload(invalidPayload, 'SYNTH-CADET', keyring);
      await assert.rejects(verifyOneToOne('SYNTH-CADET', invalidEnvelope, [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]), /ONE_TO_ONE_TEMPLATE_INELIGIBLE/);
    }
    await assert.rejects(verifyOneToOne('OTHER-CADET', encrypted, [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]));
    assert.equal(requestBody.template.length, 128);

    let healthCalls = 0;
    globalThis.fetch = (async (input: any, init: any) => {
      healthCalls += 1;
      assert.equal(String(input), 'http://127.0.0.1:8765/health/pad');
      assert.equal(init.method, 'GET');
      assert.equal(init.headers['x-service-secret'], 'x'.repeat(32));
      return { ok: true, json: async () => ({
        status: 'ready-local-pad-only', pad_enabled: true,
        pad_artifacts_cleared: true, pad_model_ready: true,
      }) } as any;
    }) as any;
    assert.equal(await isLocalFaceServiceReady(), false,
      'the primary backend no longer probes a legacy FaceAPI/PAD runtime');
    assert.equal(healthCalls, 0, 'legacy readiness must fail closed without contacting any service');
    globalThis.fetch = (async (input: any) => {
      healthCalls += 1;
      assert.equal(String(input), 'http://127.0.0.1:8765/health/pad');
      return { ok: true, json: async () => ({
        status: 'disabled', pad_enabled: false,
        pad_artifacts_cleared: false, pad_model_ready: false,
      }) } as any;
    }) as any;
    assert.equal(await isLocalFaceServiceReady(), false, 'disabled or uncleared local service must not enable camera access');

    const callsBeforeSafetyChecks = fetchCalls;
    process.env.FACE_SERVICE_URL = 'http://0.0.0.0:8765';
    await assert.rejects(verifyOneToOne('SYNTH-CADET', encrypted, [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]), /LOCAL_FACE_SERVICE_CONFIG_INVALID/);
    process.env.FACE_SERVICE_URL = 'http://127.0.0.1:8765';
    process.env.RENDER = 'true';
    await assert.rejects(verifyOneToOne('SYNTH-CADET', encrypted, [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]), /BIOMETRIC_PROVIDER_NOT_CLEARED/);
    assert.equal(await isLocalFaceServiceReady(), false, 'hosted runtime must be denied before a readiness request');
    assert.equal(healthCalls, 0, 'hosted runtime must not call a local legacy health endpoint');
    delete process.env.RENDER;
    assert.equal(fetchCalls, callsBeforeSafetyChecks, 'remote URL and hosted runtime must be denied before fetch');

    const lifecycleSource = readFileSync(path.resolve(__dirname, '../controllers/attendanceLifecycle.controller.ts'), 'utf8');
    assert.doesNotMatch(lifecycleSource, /replaceLocalGallery|refreshLocalBiometricGallery|biometricTemplate\.findMany/,
      'starting/resuming the selected-cadet pilot must not build or preload a roster gallery');
    assert.match(lifecycleSource, /isBiometricInferenceRuntimeEnabled\(\)[\s\S]{0,100}BIOMETRIC_1_TO_N_POLICY_PUBLISHED\s*&&\s*await isLocalSFaceServiceReady\(\)/);
    assert.match(lifecycleSource, /localRosterBiometric:\s*\{\s*available:\s*localSFaceServiceReady\s*\}/);
    assert.doesNotMatch(lifecycleSource, /localOneToOneBiometric/,
      'the automatic roster scanner must not inherit selected-cadet or FaceAPI readiness');

    for (const malformed of [
      { results: [{ verdict: 'MATCH' }, { verdict: 'MATCH' }, { verdict: 'MATCH' }] },
      { results: [
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8, matched_subject: 'SYNTH-CADET' },
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
      ] },
      { results: [
        { verdict: 'MATCH', pad_passed: false, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'NO_MATCH', pad_passed: true, confidence: 0, liveness_score: .9, quality_score: .8 },
      ] },
      { results: [
        { verdict: 'MATCH', pad_passed: true, confidence: 2, liveness_score: .9, quality_score: .8 },
        { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
        { verdict: 'NO_MATCH', pad_passed: true, confidence: 0, liveness_score: .9, quality_score: .8 },
      ] },
    ]) assert.throws(() => parseOneToOneVerificationResult(malformed), /ONE_TO_ONE_RESPONSE_INVALID/);

    const consensusShape = parseOneToOneVerificationResult({ results: [
      { verdict: 'MATCH', pad_passed: true, confidence: 1, liveness_score: .9, quality_score: .8 },
      { verdict: 'SPOOF_SUSPECTED', pad_passed: false, confidence: null, liveness_score: .1, quality_score: null },
      { verdict: 'MATCH', pad_passed: true, confidence: .9, liveness_score: .8, quality_score: .7 },
    ] });
    assert.equal(consensusShape.results.filter((frame) => frame.verdict === 'MATCH').length, 2);
    console.log('[PASS] Backend client decrypts one selected template server-side and sends exactly three frames to isolated 1:1 route.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const keyName of Object.keys(process.env)) if (!(keyName in savedEnv)) delete process.env[keyName];
    for (const [keyName, value] of Object.entries(savedEnv)) process.env[keyName] = value;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
