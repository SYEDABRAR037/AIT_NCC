import './test-isolation-guard';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isBiometricInferenceRuntimeEnabled,
  isLocalBiometricVolunteerRuntime,
  isPrivateHostedInferenceRuntime,
} from '../services/biometricRuntimePolicy.service';
import {
  identifySFaceRosterFrames,
  isFaceServiceIdentityReady,
  resolveFaceServiceConfig,
} from '../services/localFaceService.client';

const localEnv = {
  NODE_ENV: 'development',
  BIOMETRIC_INFERENCE_MODE: 'LOCAL_LOOPBACK',
  BIOMETRICS_ENABLED: 'true',
  BIOMETRIC_LOCAL_VOLUNTEER_MODE: 'true',
  DATABASE_URL: 'postgresql://local:local@127.0.0.1:5432/ncc_test',
  DIRECT_URL: 'postgresql://local:local@127.0.0.1:5432/ncc_test',
  FACE_SERVICE_SECRET: 'l'.repeat(40),
  FACE_SERVICE_URL: 'http://127.0.0.1:8765',
};
const privateEnv = {
  NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'api-synthetic',
  BIOMETRIC_INFERENCE_MODE: 'PRIVATE_HOSTED', BIOMETRICS_ENABLED: 'false',
  // Synthetic Render-style internal hostname; the real value must come from
  // the private service's Dashboard Connect > Internal panel.
  FACE_SERVICE_URL: 'https://sface-inference-a1b2:8000',
  FACE_SERVICE_PRIVATE_HOSTS: 'sface-inference-a1b2',
  FACE_SERVICE_PRIVATE_PORT: '8000',
  FACE_SERVICE_SERVER_CA_FILE: '',
  FACE_SERVICE_CLIENT_CERT_FILE: '',
  FACE_SERVICE_CLIENT_KEY_FILE: '',
  FACE_SERVICE_SECRET: 'p'.repeat(40),
  FACE_SERVICE_CLIENT_ID: 'ncc-backend-api',
  FACE_SERVICE_EXPECTED_ID: 'ncc-face-private',
};

async function run(): Promise<void> {
  const tlsDirectory = mkdtempSync(join(tmpdir(), 'ncc-private-tls-config-'));
  const caFile = join(tlsDirectory, 'server-ca.pem');
  const clientCertFile = join(tlsDirectory, 'client.pem');
  const clientKeyFile = join(tlsDirectory, 'client-key.pem');
  const permissiveClientKeyFile = join(tlsDirectory, 'permissive-client-key.pem');
  writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----\n');
  writeFileSync(clientCertFile, '-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----\n');
  writeFileSync(clientKeyFile, '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----\n', { mode: 0o600 });
  chmodSync(clientKeyFile, 0o600);
  writeFileSync(permissiveClientKeyFile, '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----\n', { mode: 0o644 });
  chmodSync(permissiveClientKeyFile, 0o644);
  privateEnv.FACE_SERVICE_SERVER_CA_FILE = caFile;
  privateEnv.FACE_SERVICE_CLIENT_CERT_FILE = clientCertFile;
  privateEnv.FACE_SERVICE_CLIENT_KEY_FILE = clientKeyFile;

  assert.equal(isLocalBiometricVolunteerRuntime(localEnv), true, 'explicit loopback mode preserves isolated local requirements');
  assert.equal(resolveFaceServiceConfig(localEnv).baseUrl, 'http://127.0.0.1:8765');

  assert.equal(isPrivateHostedInferenceRuntime(privateEnv), false, 'private-hosted runtime stays disabled while biometric gate is false');
  assert.equal(isBiometricInferenceRuntimeEnabled(privateEnv), false);
  const hosted = resolveFaceServiceConfig(privateEnv);
  assert.equal(hosted.mode, 'PRIVATE_HOSTED');
  assert.equal(hosted.baseUrl, 'https://sface-inference-a1b2:8000');
  assert.equal(hosted.expectedServiceId, 'ncc-face-private');

  for (const invalid of [
    { ...privateEnv, FACE_SERVICE_URL: 'https://public.example.com' },
    { ...privateEnv, FACE_SERVICE_PRIVATE_HOSTS: '' },
    { ...privateEnv, FACE_SERVICE_URL: 'http://sface-inference-a1b2:8000' },
    { ...privateEnv, FACE_SERVICE_URL: 'https://user:password@sface-inference-a1b2:8000' },
    { ...privateEnv, FACE_SERVICE_URL: 'https://127.0.0.1' },
    { ...privateEnv, FACE_SERVICE_URL: '' },
    { ...privateEnv, FACE_SERVICE_URL: 'https://sface-inference-a1b2.onrender.com:8000' },
    { ...privateEnv, FACE_SERVICE_URL: 'https://sface-inference-a1b2:8001' },
    { ...privateEnv, FACE_SERVICE_PRIVATE_PORT: '18012' },
    { ...privateEnv, FACE_SERVICE_PRIVATE_PORT: '' },
    { ...privateEnv, FACE_SERVICE_CLIENT_KEY_FILE: '' },
    { ...privateEnv, FACE_SERVICE_CLIENT_KEY_FILE: join(tlsDirectory, 'missing-key.pem') },
    { ...privateEnv, FACE_SERVICE_CLIENT_KEY_FILE: permissiveClientKeyFile },
    { ...privateEnv, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { ...privateEnv, FACE_SERVICE_SECRET: 'short' },
  ]) {
    assert.throws(() => resolveFaceServiceConfig(invalid), /PRIVATE_FACE_SERVICE_CONFIG_INVALID|FACE_SERVICE_CONFIG_INVALID/);
  }
  assert.throws(() => resolveFaceServiceConfig({ ...privateEnv, RENDER: undefined, RENDER_SERVICE_ID: undefined }), /BIOMETRIC_PROVIDER_NOT_CLEARED/);
  assert.throws(() => resolveFaceServiceConfig({ ...localEnv, BIOMETRIC_INFERENCE_MODE: 'PRIVATE_HOSTED' }), /BIOMETRIC_PROVIDER_NOT_CLEARED/,
    'hosted mode never falls back to loopback');

  const previous = new Map<string, string | undefined>();
  const keys = new Set([...Object.keys(process.env), ...Object.keys(privateEnv)]);
  for (const key of keys) previous.set(key, process.env[key]);
  try {
    for (const [key, value] of Object.entries(privateEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    process.env.BIOMETRICS_ENABLED = 'false';
    assert.equal(await isFaceServiceIdentityReady(), false, 'synthetic PEM text cannot pass a real TLS handshake');

    await assert.rejects(identifySFaceRosterFrames(
      [{ cadetId: 'SYNTH-C', embedding: [1, ...Array(127).fill(0)] }],
      [Buffer.from('frame-a'), Buffer.from('frame-b'), Buffer.from('frame-c')],
    ), /BIOMETRIC_PROVIDER_NOT_CLEARED/);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(tlsDirectory, { recursive: true, force: true });
  }
  console.log('[PASS] Local loopback config, exact private destination, TLS files, and closed biometric gates.');
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
