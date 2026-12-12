import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLegacyFaceApiRuntimeEnabled, legacyFaceApiHealth } from '../src/runtime-config.mjs';

const localEnabled = {
  NODE_ENV: 'development',
  LEGACY_FACEAPI_RUNTIME_ENABLED: 'true',
  BIOMETRICS_ENABLED: 'true',
  FACE_API_MODEL_ARTIFACTS_CLEARED: 'true',
  LEGACY_FACEAPI_BIND_HOST: '127.0.0.1',
};

test('legacy runtime defaults disabled and health never claims models are loaded', () => {
  const health = legacyFaceApiHealth({});
  assert.equal(health.status, 'disabled');
  assert.equal(health.model_loaded, false);
  assert.equal(health.inference_available, false);
});

test('legacy runtime permits only explicitly opted-in non-hosted local development', () => {
  assert.equal(isLegacyFaceApiRuntimeEnabled(localEnabled), true);
  assert.equal(isLegacyFaceApiRuntimeEnabled({ ...localEnabled, RENDER: 'true' }), false);
  assert.equal(isLegacyFaceApiRuntimeEnabled({ ...localEnabled, LEGACY_FACEAPI_BIND_HOST: '0.0.0.0' }), false);
  assert.equal(isLegacyFaceApiRuntimeEnabled({ ...localEnabled, FACE_API_MODEL_ARTIFACTS_CLEARED: 'false' }), false);
});

test('isolated server exposes health only and never claims model or inference readiness', async () => {
  const port = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serverPath = path.resolve(here, '../src/server.mjs');
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      LEGACY_FACEAPI_RUNTIME_ENABLED: 'false',
      LEGACY_FACEAPI_BIND_HOST: '127.0.0.1',
      LEGACY_FACEAPI_PORT: String(port),
    },
    stdio: 'ignore',
  });
  try {
    let health;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(300) });
        health = { response, body: await response.json() };
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.ok(health, 'loopback health endpoint should start');
    assert.equal(health.response.status, 200);
    assert.equal(health.body.status, 'disabled');
    assert.equal(health.body.model_loaded, false);
    assert.equal(health.body.inference_available, false);
    const inference = await fetch(`http://127.0.0.1:${port}/identify-roster`, { method: 'POST' });
    assert.equal(inference.status, 404);
  } finally {
    child.kill('SIGTERM');
  }
});
