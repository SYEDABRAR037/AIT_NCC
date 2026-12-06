import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  isLocalScannerReady,
  isLocalVolunteerUiEnabled,
  localReadinessMessage,
} from '../src/utils/localBiometricReadiness.mjs';

const modal = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');
const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');

test('scanner entry requires the development flag and loopback frontend', () => {
  assert.equal(isLocalVolunteerUiEnabled({ development: true, flag: 'true', hostname: 'localhost' }), true);
  assert.equal(isLocalVolunteerUiEnabled({ development: true, flag: 'false', hostname: 'localhost' }), false);
  assert.equal(isLocalVolunteerUiEnabled({ development: false, flag: 'true', hostname: 'localhost' }), false);
  assert.equal(isLocalVolunteerUiEnabled({ development: true, flag: 'true', hostname: 'ncc.example.test' }), false);
});

test('scanner button requires backend READY and ready face-service models', () => {
  const localMode = true;
  assert.equal(isLocalScannerReady({ localMode, readiness: { reason: 'READY', modelReady: true } }), true);
  for (const reason of ['FLAG_OFF', 'FACE_SERVICE_UNREACHABLE', 'MODEL_MISSING', 'MODEL_ARTIFACTS_NOT_CLEARED', 'BACKEND_UNAVAILABLE']) {
    assert.equal(isLocalScannerReady({ localMode, readiness: { reason, modelReady: false } }), false, reason);
  }
  assert.equal(isLocalScannerReady({ localMode: false, readiness: { reason: 'READY', modelReady: true } }), false);
  assert.equal(isLocalScannerReady({ localMode, readiness: { reason: 'READY', modelReady: false } }), false);
});

test('local-mode fallback explains flag, backend, service and model readiness failures', () => {
  assert.match(localReadinessMessage('FLAG_OFF'), /opt-in is off/i);
  assert.match(localReadinessMessage('BACKEND_UNAVAILABLE'), /backend could not return/i);
  assert.match(localReadinessMessage('FACE_SERVICE_UNREACHABLE'), /cannot reach the local face service/i);
  assert.match(localReadinessMessage('MODEL_MISSING'), /models are missing or not ready/i);
  assert.match(localReadinessMessage('READY'), /gallery and scanner-lease status are checked/i);
});

test('manual modal exposes the scanner only after local readiness, and preserves manual fallback', () => {
  assert.match(modal, /Open face scanner/);
  assert.match(modal, /localScannerReady && !sessionClosed/);
  assert.match(modal, /localDevelopmentUi && !localVolunteerMode/);
  assert.match(modal, /localReadinessMessage\(localReadiness\.reason\)/);
  assert.match(modal, /MANUAL ATTENDANCE MODE/);
  assert.match(modal, /Manual attendance remains available/);
  assert.match(shell, /onOpenScanner=\{\(\) =>/);
  assert.match(shell, /setBiometricCameraActive\(false\);\s*setCircularScannerActive\(true\)/);
  assert.match(shell, /session panel offers Open face scanner/);
});

test('scanner reports empty gallery, held lease and loaded session template count', () => {
  assert.match(scanner, /gallery\/refresh/);
  assert.match(scanner, /localGalleryBlockedCadets\.map/);
  assert.match(scanner, /no active face templates are loaded/i);
  assert.match(scanner, /out-of-scope cadets are hidden/i);
  assert.match(scanner, /lock held by \$\{lockHolder\?\.fullName/);
  assert.match(scanner, /Session gallery: \{localGalleryTemplateCount\} enrolled template/);
  assert.match(scanner, /templateCount\) \|\| 0/);
});
