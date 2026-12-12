import './test-isolation-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isLocalFaceServiceReady } from '../services/localFaceService.client';

async function run(): Promise<void> {
  const root = path.resolve(__dirname, '../..');
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(manifest.dependencies['@tensorflow/tfjs-node'], undefined);
  assert.equal(manifest.dependencies['@vladmandic/face-api'], undefined);
  assert.equal(manifest.devDependencies['@tensorflow/tfjs-node'], undefined);
  assert.equal(manifest.devDependencies['@vladmandic/face-api'], undefined);
  assert.equal(Object.keys(lock.packages || {}).some((name) => name.includes('@tensorflow/tfjs-node') || name.includes('@vladmandic/face-api')), false,
    'primary backend lockfile must not resolve the isolated runtime dependencies');
  const backend = readFileSync(path.join(root, 'src/services/localFaceService.client.ts'), 'utf8');
  assert.doesNotMatch(backend, /@tensorflow\/tfjs-node|@vladmandic\/face-api|faceApiRecognition\.service/);
  assert.equal(await isLocalFaceServiceReady(), false, 'primary backend never reports the legacy runtime ready');
  const roster = readFileSync(path.join(root, 'src/services/biometricSFaceRosterTemplates.service.ts'), 'utf8');
  assert.match(roster, /providerId:\s*SFACE_PROVIDER_ID/);
  assert.match(roster, /sface-float32-128-v1/);
  console.log('[PASS] Primary backend has no FaceAPI/TensorFlow dependencies; legacy readiness fails closed; SFace roster remains provider/format-specific.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
