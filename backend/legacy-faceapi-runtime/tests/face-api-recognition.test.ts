import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  FACE_API_DESCRIPTOR_FORMAT,
  FACE_API_DISTANCE_THRESHOLD,
  FACE_API_MODEL_ASSET_SHA256,
  FACE_API_MODEL_NAME,
  FACE_API_MODEL_VERSION,
  FACE_API_PROVIDER_ID,
  FaceApiRuntimeError,
  isFaceApiRuntimeReady,
  jpegDimensions,
  matchFaceApiDescriptor,
} from '../src/faceApiRecognition.service';
const { isLegacyFaceApiRuntimeEnabled } = require('../src/runtime-policy.cjs') as {
  isLegacyFaceApiRuntimeEnabled: (env?: NodeJS.ProcessEnv) => boolean;
};

function jpegWithDimensions(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  ]);
}

async function run(): Promise<void> {
  assert.equal(FACE_API_DESCRIPTOR_FORMAT, 'face-api-float32-128-v1');
  assert.equal(FACE_API_MODEL_NAME, 'vladmandic-face-api-tinyface-landmark68tiny-recognition');
  assert.match(FACE_API_MODEL_VERSION, /^1\.7\.15\+assets-sha256-[a-f0-9]{64}$/);
  assert.equal(FACE_API_DISTANCE_THRESHOLD, 0.58);
  const modelDirectory = path.resolve(__dirname, '../../../frontend/public/models');
  const assetManifest = JSON.parse(readFileSync(path.resolve(__dirname, '../model-assets.json'), 'utf8'));
  assert.equal(assetManifest.providerId, FACE_API_PROVIDER_ID);
  assert.equal(assetManifest.modelName, FACE_API_MODEL_NAME);
  assert.equal(assetManifest.version, FACE_API_MODEL_VERSION);
  assert.equal(assetManifest.descriptorFormat, FACE_API_DESCRIPTOR_FORMAT);
  for (const [name, expectedHash] of Object.entries(FACE_API_MODEL_ASSET_SHA256)) {
    const actualHash = createHash('sha256').update(readFileSync(path.join(modelDirectory, name))).digest('hex');
    assert.equal(actualHash, expectedHash, `${name} must match the pinned historical asset checksum`);
    assert.equal(assetManifest.artifacts[name], expectedHash, `${name} must be pinned by the isolated runtime manifest`);
  }

  const selected = Array.from({ length: 128 }, (_, index) => index / 128);
  const near = selected.map((value, index) => value + (index === 0 ? 0.01 : 0));
  const distant = selected.map((value, index) => value + (index === 0 ? 0.8 : 0));
  assert.deepEqual(matchFaceApiDescriptor(near, [
    { cadetId: 'SYNTH-C-1', descriptor: selected },
    { cadetId: 'SYNTH-C-2', descriptor: distant },
  ]).matched, true);
  const accepted = matchFaceApiDescriptor(near, [{ cadetId: 'SYNTH-C-1', descriptor: selected }]);
  assert.equal(accepted.matched, true);
  if (accepted.matched) assert.equal(accepted.cadetId, 'SYNTH-C-1');
  assert.deepEqual(matchFaceApiDescriptor(selected, [
    { cadetId: 'SYNTH-C-1', descriptor: selected },
    { cadetId: 'SYNTH-C-2', descriptor: selected },
  ]), { matched: false, reason: 'UNKNOWN_OR_AMBIGUOUS' });
  assert.deepEqual(matchFaceApiDescriptor(selected, [
    { cadetId: 'SYNTH-C-1', descriptor: distant },
  ]), { matched: false, reason: 'UNKNOWN_OR_AMBIGUOUS' });
  const boundaryTemplate = Array.from({ length: 128 }, (_, index) => index === 1 ? 1 : 0);
  const boundaryProbe = boundaryTemplate.map((value, index) => value + (index === 0 ? 0.58 : 0));
  const thresholdResult = matchFaceApiDescriptor(boundaryProbe, [{ cadetId: 'SYNTH-C-1', descriptor: boundaryTemplate }]);
  assert.equal(thresholdResult.matched, true, 'the historical backend accepted Euclidean distance equal to 0.58');
  assert.deepEqual(matchFaceApiDescriptor([Number.NaN, ...Array(127).fill(0)], [
    { cadetId: 'SYNTH-C-1', descriptor: selected },
  ]), { matched: false, reason: 'INVALID_DESCRIPTOR' });

  assert.deepEqual(jpegDimensions(jpegWithDimensions(640, 480)), { width: 640, height: 480 });
  assert.throws(() => jpegDimensions(Buffer.from([0x89, 0x50, 0x4e, 0x47])), (error: any) =>
    error instanceof FaceApiRuntimeError && error.code === 'JPEG_INVALID');
  assert.throws(() => jpegDimensions(jpegWithDimensions(0, 0)), (error: any) =>
    error instanceof FaceApiRuntimeError && error.code === 'JPEG_INVALID');

  const priorBiometrics = process.env.BIOMETRICS_ENABLED;
  const priorClearance = process.env.FACE_API_MODEL_ARTIFACTS_CLEARED;
  try {
    process.env.BIOMETRICS_ENABLED = 'false';
    process.env.FACE_API_MODEL_ARTIFACTS_CLEARED = 'false';
    assert.equal(await isFaceApiRuntimeReady(), false, 'unapproved FaceAPI assets must not be initialized');
  } finally {
    if (priorBiometrics === undefined) delete process.env.BIOMETRICS_ENABLED; else process.env.BIOMETRICS_ENABLED = priorBiometrics;
    if (priorClearance === undefined) delete process.env.FACE_API_MODEL_ARTIFACTS_CLEARED; else process.env.FACE_API_MODEL_ARTIFACTS_CLEARED = priorClearance;
  }

  assert.equal(isLegacyFaceApiRuntimeEnabled({
    NODE_ENV: 'production', LEGACY_FACEAPI_RUNTIME_ENABLED: 'true', BIOMETRICS_ENABLED: 'true',
    FACE_API_MODEL_ARTIFACTS_CLEARED: 'true', LEGACY_FACEAPI_BIND_HOST: '127.0.0.1', RENDER: 'true',
  }), false, 'hosted markers disable the isolated runtime irrespective of flags in supplied test configuration');

  console.log('[PASS] Synthetic FaceAPI descriptor contract, historical 0.58 backend threshold, unique 1:N matching, JPEG bounds, and fail-closed unapproved runtime gate.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
