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

test('modal reports the selected cadet and directs missing consent to the cadet account', () => {
  assert.match(enrollment, /if \(!testOnly && !hasConsent\)/);
  assert.match(enrollment, /This cadet must grant consent from their own account/);
  assert.match(enrollment, /Log in using regimental number/);
  assert.match(enrollment, /aria-label="Selected cadet"/);
  assert.match(shell, /regimentalNumber=\{String\(enrollCadetTarget\.regimentalNumber/);
});

test('guided enrollment auto-analyzes one frame and captures only the expected live pose', () => {
  assert.match(enrollment, /FRONT.*Look straight ahead/);
  assert.match(enrollment, /LEFT.*Turn slightly left/);
  assert.match(enrollment, /RIGHT.*Turn slightly right/);
  assert.match(enrollment, /UP.*Tilt your chin slightly up/);
  assert.match(enrollment, /DOWN.*Tilt your chin slightly down/);
  assert.match(enrollment, /enroll\/analyze-sample/);
  assert.match(enrollment, /data\.accepted/);
  assert.match(enrollment, /data\.pose !== expected\.key/);
  assert.match(enrollment, /Guided capture progress: \{samples\.length\}\/5/);
  assert.doesNotMatch(enrollment, /Capture 5 samples/);
  for (const reason of ['FACE_TOO_DARK', 'FACE_TOO_FAR', 'FACE_BLURRY', 'LIVENESS_FAILED', 'MULTIPLE_FACES']) assert.ok(enrollment.includes(reason));
});

test('preview-only camera check does not start guided analysis', () => {
  assert.match(enrollment, /Test camera \(preview only\)/);
  assert.match(enrollment, /previewOnly && previewReady/);
  assert.match(enrollment, /No image is captured, uploaded, or saved/);
  assert.match(enrollment, /previewOnly \|\| !previewReady/);
  assert.match(enrollment, /setCaptureStarted\(!testOnly\)/);
});

test('successful camera acquisition binds the live stream and starts auto capture after video playback', () => {
  assert.match(enrollment, /video\.srcObject = stream/);
  assert.match(enrollment, /await video\.play\(\)/);
  assert.match(enrollment, /onPlaying=\{\(\) => setPreviewReady\(true\)\}/);
  assert.match(enrollment, /onPlaying=\{\(\) => setPreviewReady\(true\)\}/);
  assert.match(enrollment, /if \(!captureStarted \|\| previewOnly \|\| !previewReady/);
  assert.match(enrollment, /streamRef\.current\?\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
});

test('Senior Cadet panel opens enrollment for the selected cadet profile', () => {
  assert.match(shell, /Local face enrollment \/ consent status/);
  assert.match(shell, /cadetId=\{String\(enrollCadetTarget\.id\)\}/);
});

test('scanner confirmations include the verified cadet regimental number everywhere', () => {
  const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
  assert.ok(scanner.includes('setManualFeedback(`${cadet.fullName} — ${cadet.regimentalNumber} — Marked Present`)'));
  assert.ok(scanner.includes('${lastMatched.fullName} — ${lastMatched.regimentalNumber} — Marked Present'));
  assert.ok(scanner.includes('{entry.fullName} — {entry.regimentalNumber} — Marked Present'));
});
