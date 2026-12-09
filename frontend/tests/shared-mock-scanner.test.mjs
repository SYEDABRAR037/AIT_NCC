import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createMockCameraAdapter } from '../src/components/attendance/prototype/mockCameraAdapter.mjs';
import { MockCameraLifecycle } from '../src/components/attendance/prototype/mockCameraLifecycle.mjs';

const prototypeRoot = new URL('../src/components/attendance/prototype/', import.meta.url);
const shared = readFileSync(new URL('SharedMockScanner.tsx', prototypeRoot), 'utf8');
const sharedStyles = readFileSync(new URL('SharedMockScanner.css', prototypeRoot), 'utf8');
const lifecycleSource = readFileSync(new URL('mockCameraLifecycle.mjs', prototypeRoot), 'utf8');
const adapterSource = readFileSync(new URL('mockCameraAdapter.mjs', prototypeRoot), 'utf8');
const enrollment = readFileSync(new URL('EnrollmentScannerPrototype.tsx', prototypeRoot), 'utf8');
const attendance = readFileSync(new URL('AttendanceScannerPrototype.tsx', prototypeRoot), 'utf8');
const manualAttendance = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const unavailableEnrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const roleShell = readFileSync(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createSession(deviceId, frames = ['synthetic-frame-placeholder', 'synthetic-frame-placeholder-2']) {
  return {
    id: `session-${deviceId}-${Math.random()}`,
    deviceId,
    label: 'Synthetic preview only',
    previewFrame: frames[0],
    previewFrames: Object.freeze(frames),
    released: false,
    releaseCalls: 0,
    release() { this.releaseCalls += 1; this.released = true; },
  };
}

function createAdapter({ permission = 'granted', open } = {}) {
  return {
    async listCameras() {
      return [
        { deviceId: 'synthetic-camera-1', label: 'Mock front camera' },
        { deviceId: 'synthetic-camera-2', label: 'Mock alternate camera' },
      ];
    },
    async requestPermission() { return typeof permission === 'function' ? permission() : permission; },
    async openSession(deviceId) { return open ? open(deviceId) : createSession(deviceId); },
    async open(deviceId) { return this.openSession(deviceId); },
  };
}

test('both prototypes use the same shared mock-only scanner component', () => {
  assert.match(enrollment, /import \{ SharedMockScanner \} from '\.\/SharedMockScanner'/);
  assert.match(attendance, /import \{ SharedMockScanner \} from '\.\/SharedMockScanner'/);
  assert.match(enrollment, /<SharedMockScanner mode="enrollment"/);
  assert.match(attendance, /<SharedMockScanner mode="attendance"/);
  assert.match(shared, /<div className=\{`mock-scanner-viewport/);
  assert.match(sharedStyles, /scaleX\(-1\)/);
  assert.match(shared, /new MockCameraLifecycle\(adapter/);
  assert.match(shared, /lifecycle\.dispose\(\)/);
  assert.match(shared, /lifecycleRef\.current\?\.stop\(\)/);
  assert.match(shared, /lifecycleRef\.current\?\.setMode\(mode\)/);
  assert.match(shared, /lifecycleRef\.current\?\.selectCamera/);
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

test('adapter frames are consumed by the component and rendered as local synthetic SVG previews', async () => {
  const adapter = createMockCameraAdapter();
  const lifecycle = new MockCameraLifecycle(adapter, () => {});
  await lifecycle.start('enrollment');
  assert.equal(lifecycle.snapshot.previewFrame, 'synthetic-frame-placeholder');
  assert.match(shared, /frame=\{previewFrame\}/);
  assert.match(shared, /data-frame=\{frame\}/);
  assert.match(shared, /<svg viewBox="0 0 320 320"/);
  assert.match(shared, /data-camera-id=\{deviceId\}/);
  assert.match(shared, /Next synthetic frame/);
  lifecycle.nextFrame();
  assert.equal(lifecycle.snapshot.previewFrame, 'synthetic-frame-placeholder-2');
  assert.equal(lifecycle.snapshot.previewFrameIndex, 1);
  lifecycle.dispose();
});

test('camera switching releases the previous session and changes the displayed preview identity', async () => {
  const sessions = [];
  const adapter = createAdapter({ open: async (deviceId) => {
    const session = createSession(deviceId);
    sessions.push(session);
    return session;
  } });
  const lifecycle = new MockCameraLifecycle(adapter, () => {});
  await lifecycle.start('attendance');
  const first = sessions[0];
  await lifecycle.selectCamera('synthetic-camera-2');
  assert.equal(first.released, true);
  assert.equal(first.releaseCalls, 1);
  assert.equal(lifecycle.snapshot.selectedDeviceId, 'synthetic-camera-2');
  assert.equal(lifecycle.snapshot.selectedDeviceLabel, 'Mock alternate camera');
  assert.equal(lifecycle.snapshot.previewFrame, 'synthetic-frame-placeholder');
  lifecycle.dispose();
  assert.equal(sessions[1].released, true);
});

test('closing and unmounting dispose active synthetic sessions', async () => {
  const closedSession = createSession('synthetic-camera-1');
  const closeManager = new MockCameraLifecycle(createAdapter({ open: async () => closedSession }), () => {});
  await closeManager.start('enrollment');
  closeManager.stop();
  assert.equal(closedSession.released, true);
  assert.equal(closeManager.snapshot.previewFrame, null);
  closeManager.dispose();

  const unmountedSession = createSession('synthetic-camera-1');
  const unmountManager = new MockCameraLifecycle(createAdapter({ open: async () => unmountedSession }), () => {});
  await unmountManager.start('attendance');
  unmountManager.dispose();
  assert.equal(unmountedSession.released, true);
  assert.equal(unmountedSession.releaseCalls, 1);
});

test('changing scanner mode releases the prior mode session before starting the next mode', async () => {
  const sessions = [];
  const adapter = createAdapter({ open: async (deviceId) => {
    const session = createSession(deviceId, [`frame-${sessions.length}-a`, `frame-${sessions.length}-b`]);
    sessions.push(session);
    return session;
  } });
  const lifecycle = new MockCameraLifecycle(adapter, () => {});
  await lifecycle.start('enrollment');
  const enrollmentSession = sessions[0];
  await lifecycle.setMode('attendance');
  assert.equal(enrollmentSession.released, true);
  assert.equal(lifecycle.mode, 'attendance');
  assert.equal(sessions.length, 2);
  lifecycle.dispose();
  assert.equal(sessions[1].released, true);
});

test('obsolete asynchronous initialization releases its returned session instead of attaching it', async () => {
  const pendingOpen = deferred();
  const ready = deferred();
  const staleSession = createSession('synthetic-camera-1');
  const adapter = createAdapter({ open: async () => {
    ready.resolve();
    return pendingOpen.promise;
  } });
  const snapshots = [];
  const lifecycle = new MockCameraLifecycle(adapter, (snapshot) => snapshots.push({ ...snapshot }));
  const starting = lifecycle.start('enrollment');
  await ready.promise;
  lifecycle.stop();
  pendingOpen.resolve(staleSession);
  await starting;
  assert.equal(staleSession.released, true);
  assert.equal(lifecycle.snapshot.previewFrame, null);
  assert.ok(!snapshots.some((snapshot) => snapshot.previewFrame));
  lifecycle.dispose();
});

test('permission denial is visible and retry can complete after mock permission is granted', async () => {
  let permission = 'denied';
  const adapter = createAdapter({ permission: () => permission });
  const lifecycle = new MockCameraLifecycle(adapter, () => {});
  await lifecycle.start('enrollment');
  assert.equal(lifecycle.snapshot.permission, 'denied');
  assert.match(lifecycle.snapshot.error, /permission was denied/i);
  assert.match(shared, /Retry mock preview/);
  permission = 'granted';
  await lifecycle.retry();
  assert.equal(lifecycle.snapshot.permission, 'granted');
  assert.equal(lifecycle.snapshot.error, '');
  assert.ok(lifecycle.snapshot.previewFrame);
  lifecycle.dispose();
});

test('initialization failure leaves retryable state and no attached session', async () => {
  let shouldFail = true;
  const adapter = createAdapter({ open: async (deviceId) => {
    if (shouldFail) throw new Error('mock init failure');
    return createSession(deviceId);
  } });
  const lifecycle = new MockCameraLifecycle(adapter, () => {});
  await lifecycle.start('attendance');
  assert.match(lifecycle.snapshot.error, /could not be initialized/i);
  assert.equal(lifecycle.snapshot.previewFrame, null);
  shouldFail = false;
  await lifecycle.retry();
  assert.ok(lifecycle.snapshot.previewFrame);
  lifecycle.dispose();
});

test('no real camera permissions, capture, biometric endpoints, or attendance processing are connected', async () => {
  const deniedAdapter = createMockCameraAdapter({ permission: 'denied' });
  assert.equal(await deniedAdapter.requestPermission(), 'denied');
  await assert.rejects(deniedAdapter.open('synthetic-camera-1'), /MOCK_CAMERA_PERMISSION_NOT_GRANTED/);

  const unavailableAdapter = createMockCameraAdapter({ permission: 'unavailable' });
  assert.deepEqual(await unavailableAdapter.listCameras(), []);
  const prototypeCode = `${shared}\n${enrollment}\n${attendance}\n${lifecycleSource}\n${adapterSource}`;
  assert.doesNotMatch(prototypeCode, /navigator\.mediaDevices|getUserMedia|safeApiFetch|fetch\s*\(|\/api\//i);
  assert.doesNotMatch(unavailableEnrollment, /navigator\.mediaDevices|getUserMedia|safeApiFetch|biometrics\/enroll/i);
  assert.match(manualAttendance, /sessions\/\$\{session\.id\}\/mark/);
  assert.doesNotMatch(roleShell, /prototype\/(SharedMockScanner|EnrollmentScannerPrototype|AttendanceScannerPrototype)/);
});
