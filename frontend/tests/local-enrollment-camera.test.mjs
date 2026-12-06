import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { localCameraContextError, localCameraErrorMessage } from '../src/utils/localCameraErrors.mjs';

const enrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');

test('camera permission errors identify the browser error and explain recovery', () => {
  assert.match(localCameraErrorMessage({ name: 'NotAllowedError' }), /denied camera permission.*NotAllowedError/i);
  assert.match(localCameraErrorMessage({ name: 'NotFoundError' }), /No camera was found.*NotFoundError/i);
  assert.match(localCameraErrorMessage({ name: 'NotReadableError' }), /in use by another app.*NotReadableError/i);
  assert.match(localCameraErrorMessage({ name: 'SecurityError' }), /security reasons.*SecurityError/i);
  assert.match(localCameraErrorMessage({ name: 'UnknownDeviceError' }), /UnknownDeviceError/);
});

test('insecure non-loopback contexts explain the HTTPS requirement', () => {
  assert.match(localCameraContextError({ secureContext: false, hostname: '192.168.1.9' }), /secure context.*HTTPS.*InsecureContext/i);
  assert.equal(localCameraContextError({ secureContext: false, hostname: 'localhost' }), '');
  assert.equal(localCameraContextError({ secureContext: true, hostname: 'ncc.example.test' }), '');
});

test('modal reports consent failures and keeps the preview-only camera check independent', () => {
  assert.match(enrollment, /if \(!testOnly && !hasConsent\)/);
  assert.match(enrollment, /No active cadet consent/);
  assert.match(enrollment, /Test camera \(preview only\)/);
  assert.match(enrollment, /previewOnly && previewReady/);
  assert.match(enrollment, /No image is captured, uploaded, or saved/);
  assert.match(enrollment, /disabled=\{busy \|\| !previewReady \|\| !hasConsent \|\| !localServiceReady\}[\s\S]{0,180}Capture 5 samples/);
});

test('successful camera acquisition binds the live stream and waits for video playback before capture', () => {
  assert.match(enrollment, /video\.srcObject = stream/);
  assert.match(enrollment, /await video\.play\(\)/);
  assert.match(enrollment, /onPlaying=\{\(\) => setPreviewReady\(true\)\}/);
  assert.match(enrollment, /Wait until the live camera preview is ready/);
  assert.match(enrollment, /streamRef\.current\?\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
});

test('Senior Cadet panel opens enrollment for the selected cadet profile', () => {
  assert.match(shell, /Local face enrollment \/ consent status/);
  assert.match(shell, /cadetId=\{String\(enrollCadetTarget\.id\)\}/);
});
