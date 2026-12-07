import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { localCameraContextError, localCameraErrorMessage } from '../src/utils/localCameraErrors.mjs';
import { attendanceConfirmation } from '../src/utils/activeLivenessUi.mjs';

const enrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const enrollmentCapture = readFileSync(new URL('../src/utils/faceEnrollmentCapture.mjs', import.meta.url), 'utf8');
const activeLivenessUi = readFileSync(new URL('../src/utils/activeLivenessUi.mjs', import.meta.url), 'utf8');
const scannerFile = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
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
  assert.match(enrollment, /The cadet must grant consent from their own account/);
  assert.match(enrollment, /The cadet must grant consent from their own account\{regimentalNumber \? ` using \$\{regimentalNumber\}` : ''\}/);
  assert.match(enrollment, /face-enrollment-person-cell/);
  assert.match(shell, /regimentalNumber=\{String\(enrollCadetTarget\.regimentalNumber/);
});

test('guided enrollment auto-analyzes one frame and captures only the expected live pose', () => {
  assert.match(enrollment, /FRONTAL samples|frontal sample/i);
  assert.match(enrollmentCapture, /ENROLLMENT_SAMPLE_INTERVAL_MS = 1000/);
  assert.match(enrollment, /data.pose !== expected.key/);
  assert.doesNotMatch(enrollment, /Turn slightly left|Turn slightly right|Tilt your chin/);
  assert.match(enrollment, /enroll\/analyze-sample/);
  assert.match(enrollment, /data\.accepted/);
  assert.match(enrollment, /face-enrollment-progress-copy/);
  assert.match(enrollment, /previousCapture === null \|\| cadence.complete/);
  assert.doesNotMatch(enrollment, /Capture 5 samples/);
  for (const reason of ['FACE_TOO_DARK', 'FACE_BACKLIT', 'FACE_TOO_FAR', 'FACE_BLURRY', 'LIVENESS_FAILED', 'MULTIPLE_FACES']) assert.ok(enrollmentCapture.includes(reason));
});

test('preview-only camera check does not start guided analysis', () => {
  assert.match(enrollment, /Test camera \(preview only\)/);
  assert.match(enrollment, /previewOnly && previewReady/);
  assert.match(enrollment, /Preview only — no samples captured/);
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
  assert.ok(scannerFile.includes('attendanceConfirmation(lastMatched.regimentalNumber, lastMatched.fullName)'));
  assert.ok(scannerFile.includes('attendanceConfirmation(entry.regimentalNumber, entry.fullName)'));
  assert.ok(scannerFile.includes('active-liveness/start'));
  assert.ok(scannerFile.includes('active-liveness/${encodeURIComponent(activeChallengeId)}/frame'));
  assert.ok(activeLivenessUi.includes("'Blink once'"));
  assert.ok(scannerFile.includes('activeChallengeId'));
  assert.equal(attendanceConfirmation('MH24SDA100301', 'Synthetic Cadet One'), 'MH24SDA100301 — Synthetic Cadet One — Marked Present');
  assert.match(scannerFile, /className=\{scannerState === 'SUCCESS' \? 'scanner-success-confirmation' : undefined\}/);
  assert.match(scannerFile, /scannerState !== 'SUCCESS' && activeChallengePrompt/);
  const scannerStyles = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.css', import.meta.url), 'utf8');
  assert.match(scannerStyles, /\.scanner-success-confirmation\s*\{[^}]*font-size: clamp\(24px, 2\.2vw, 28px\);[^}]*font-weight: 600;/s);
  assert.match(scannerStyles, /\.scanner-success-timing\s*\{[^}]*font-weight: 400;/s);
  assert.match(scannerFile, /window\.setTimeout\(\(\) => \{\s*setScannerState\('READY_TO_SCAN'\)/);
  assert.ok(scannerFile.includes('Face seen → present'));
});
