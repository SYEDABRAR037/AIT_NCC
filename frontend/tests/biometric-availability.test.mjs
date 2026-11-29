import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scanner = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const enrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const joinNcc = readFileSync(new URL('../src/components/home/JoinNCC.tsx', import.meta.url), 'utf8');

test('scanner remains camera-free and uses only the authorized manual attendance route', () => {
  assert.doesNotMatch(scanner, /getUserMedia|face-api|verify-face|eligible-biometrics|verification-challenge/);
  assert.match(scanner, /eligible-cadets/);
  assert.match(scanner, /sessions\/\$\{session\.id\}\/mark/);
  assert.match(scanner, /Biometric verification unavailable/);
});

test('enrollment does not open camera or submit templates and explains technical provider readiness', () => {
  assert.doesNotMatch(enrollment, /navigator\.mediaDevices|getUserMedia|faceapi|loadFromUri|detectAllFaces|safeApiFetch|biometrics\/enroll|descriptor|qualityScore/i);
  assert.match(enrollment, /Biometric enrollment is currently unavailable pending security and model clearance\./);
  assert.match(enrollment, /Camera access remains off/);
  assert.match(enrollment, /No face image or biometric template is captured, processed, submitted, or saved/);
  assert.match(enrollment, /Cadet consent will be required before any future camera use/);
});

test('homepage does not promise active biometric enrollment', () => {
  assert.doesNotMatch(joinNcc, /Complete face registration with an authorized Senior Cadet/);
  assert.match(joinNcc, /Biometric enrollment is currently unavailable pending security and model clearance\./);
  assert.match(joinNcc, /item\.step !== '03'/);
});
