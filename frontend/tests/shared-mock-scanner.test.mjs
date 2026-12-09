import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createMockCameraAdapter } from '../src/components/attendance/prototype/mockCameraAdapter.mjs';

const prototypeRoot = new URL('../src/components/attendance/prototype/', import.meta.url);
const shared = readFileSync(new URL('SharedMockScanner.tsx', prototypeRoot), 'utf8');
const sharedStyles = readFileSync(new URL('SharedMockScanner.css', prototypeRoot), 'utf8');
const enrollment = readFileSync(new URL('EnrollmentScannerPrototype.tsx', prototypeRoot), 'utf8');
const attendance = readFileSync(new URL('AttendanceScannerPrototype.tsx', prototypeRoot), 'utf8');
const manualAttendance = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const unavailableEnrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const roleShell = readFileSync(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');

test('enrollment and attendance prototypes consume one shared camera presentation component', () => {
  assert.match(enrollment, /import \{ SharedMockScanner \} from '\.\/SharedMockScanner'/);
  assert.match(attendance, /import \{ SharedMockScanner \} from '\.\/SharedMockScanner'/);
  assert.match(enrollment, /<SharedMockScanner mode="enrollment"/);
  assert.match(attendance, /<SharedMockScanner mode="attendance"/);
  assert.match(shared, /Circular|mock-scanner-viewport/);
  assert.match(sharedStyles, /scaleX\(-1\)/);
  assert.match(shared, /mock-camera-select/);
});

test('workflow state machines remain separate and synthetic only', () => {
  for (const state of ['SUBJECT_BOUND_CONSENT', 'GUIDED_SAMPLE_CAPTURE', 'SERVER_VALIDATION', 'QUALITY_CHECK', 'ENROLLMENT_RESULT']) {
    assert.ok(enrollment.includes(state), `enrollment state ${state} exists`);
  }
  for (const state of ['ACCOUNT_IDENTIFICATION', 'LIVE_VERIFICATION', 'PAD_RESULT_MOCK', 'ONE_TO_ONE_RESULT', 'ATTENDANCE_RESULT']) {
    assert.ok(attendance.includes(state), `attendance state ${state} exists`);
  }
  assert.match(enrollment, /TEST-SUBJECT-001/);
  assert.match(attendance, /TEST-CADET-001/);
  assert.match(enrollment, /No template is generated or stored/);
  assert.match(attendance, /No attendance record is created or changed/);
});

test('shared scanner lifecycle releases mock resources on close and mode changes', () => {
  assert.match(shared, /useEffect\(\(\) =>/);
  assert.match(shared, /\[adapter, mode, open, retryKey\]/);
  assert.match(shared, /sessionRef\.current\?\.release\(\)/);
  assert.match(shared, /return \(\) => \{[\s\S]*?sessionRef\.current\?\.release\(\)/);
});

test('mock permission denial and retry behavior are represented without browser permissions', async () => {
  const deniedAdapter = createMockCameraAdapter({ permission: 'denied' });
  assert.equal(await deniedAdapter.requestPermission(), 'denied');
  await assert.rejects(deniedAdapter.open('synthetic-camera-1'), /MOCK_CAMERA_PERMISSION_NOT_GRANTED/);
  assert.match(shared, /Mock camera permission was denied/);
  assert.match(shared, /Retry mock preview/);

  const unavailableAdapter = createMockCameraAdapter({ permission: 'unavailable' });
  assert.deepEqual(await unavailableAdapter.listCameras(), []);
  assert.match(shared, /No synthetic camera is available/);
});

test('mock camera sessions release cleanly and no real camera or biometric endpoint is used', async () => {
  const adapter = createMockCameraAdapter();
  const cameras = await adapter.listCameras();
  assert.equal(cameras.length, 2);
  const session = await adapter.open(cameras[0].deviceId);
  assert.equal(session.released, false);
  assert.equal(session.previewFrame, 'synthetic-frame-placeholder');
  assert.deepEqual(session.previewFrames, ['synthetic-frame-placeholder', 'synthetic-frame-placeholder-2']);
  session.release();
  assert.equal(session.released, true);

  const prototypeCode = `${shared}\n${enrollment}\n${attendance}`;
  assert.doesNotMatch(prototypeCode, /navigator\.mediaDevices|getUserMedia|safeApiFetch|fetch\s*\(|\/api\//i);
  assert.doesNotMatch(unavailableEnrollment, /navigator\.mediaDevices|getUserMedia|safeApiFetch|biometrics\/enroll/i);
  assert.match(manualAttendance, /sessions\/\$\{session\.id\}\/mark/);
  assert.doesNotMatch(roleShell, /prototype\/(SharedMockScanner|EnrollmentScannerPrototype|AttendanceScannerPrototype)/);
});
