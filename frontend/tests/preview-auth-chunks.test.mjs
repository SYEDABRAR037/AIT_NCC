import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { generateNetlifyFiles } = require('../scripts/generate-redirects.cjs');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'ncc-preview-auth-assets-'));
const assets = path.join(output, 'assets');

try {
  fs.mkdirSync(assets, { recursive: true });
  for (const name of [
    'LoginModal-preview.js',
    'OTPVerification-preview.js',
    'RegisterModal-preview.js',
    'FaceEnrollmentModal-preview.js',
  ]) fs.writeFileSync(path.join(assets, name), 'synthetic test asset');

  generateNetlifyFiles({ CONTEXT: 'deploy-preview', VITE_PUBLIC_PREVIEW_MODE: 'false' }, output);

  for (const name of ['LoginModal-preview.js', 'OTPVerification-preview.js', 'RegisterModal-preview.js']) {
    assert.ok(fs.existsSync(path.join(assets, name)), `${name} must remain available so auth links cannot reference a deleted chunk`);
  }
  assert.ok(!fs.existsSync(path.join(assets, 'FaceEnrollmentModal-preview.js')), 'Biometric chunks remain excluded from public previews');
} finally {
  fs.rmSync(output, { recursive: true, force: true });
}

console.log('Public preview auth chunk availability tests passed.');
