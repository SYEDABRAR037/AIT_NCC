import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CameraStreamLifecycle } from '../src/components/attendance/cameraStreamLifecycle.mjs';

const root = new URL('../src/', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

function fakeStream() {
  let stopCount = 0;
  const track = { stop() { stopCount += 1; } };
  return { stream: { getTracks: () => [track] }, stopped: () => stopCount };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('Senior and Platoon Senior expose the camera station and keep manual attendance separate', async () => {
  const shell = await read('components/shells/RoleShellView.tsx');
  assert.match(shell, /const CircularFaceScanner = React\.lazy\(\(\) => import\('\.\.\/attendance\/CircularFaceScanner'\)/);
  assert.match(shell, /role === 'SENIOR'[\s\S]{0,6500}ATTENDANCE STATION/);
  assert.match(shell, /role === 'PLATOON_SENIOR'[\s\S]{0,6500}ATTENDANCE STATION/);
  assert.match(shell, /setManualRosterOpen\(true\)/);
  assert.match(shell, /OPEN MANUAL ATTENDANCE/);
  assert.match(shell, /manualRosterOpen && selectedAttendanceSession[\s\S]*?<FaceAttendanceModal/);
  assert.match(shell, /circularScannerActive && selectedAttendanceSession/);
  assert.match(shell, /<CircularFaceScanner/);
});

test('scanner component uses the shared lifecycle owner and presents permission fallback/retry', async () => {
  const scanner = await read('components/attendance/CircularFaceScanner.tsx');
  assert.match(scanner, /new CameraStreamLifecycle/);
  assert.match(scanner, /cameraLifecycleRef\.current\?\.dispose\(\)/);
  assert.match(scanner, /const lifecycle = getCameraLifecycle\(\);[\s\S]{0,100}lifecycle\.start\(/);
  assert.match(scanner, /cameraLifecycleRef\.current\?\.dispose\(\);\s*cameraLifecycleRef\.current = null/);
  assert.match(scanner, /Camera permission blocked by browser or site policy/);
  assert.match(scanner, /Switch to Manual/);
  assert.match(scanner, /Retry Camera/);
  assert.match(scanner, /\/api\/attendance\/sessions\/\$\{session\.id\}\/scan/);
});

test('camera selection starts a new stream and releases the previous stream', async () => {
  const created = [];
  const controller = new CameraStreamLifecycle({
    mediaDevices: { async getUserMedia(constraints) { const entry = fakeStream(); created.push({ ...entry, constraints }); return entry.stream; } },
  });
  const first = await controller.start({ video: { deviceId: { exact: 'camera-a' } } });
  const second = await controller.start({ video: { deviceId: { exact: 'camera-b' } } });
  assert.equal(created[0].stopped(), 1);
  assert.equal(created[1].stopped(), 0);
  assert.equal(controller.isActive(second), true);
  assert.equal(created[1].constraints.video.deviceId.exact, 'camera-b');
  assert.notEqual(first, second);
  controller.dispose();
  assert.equal(created[1].stopped(), 1);
});

test('stop and unmount dispose active streams and invalidate pending initialization', async () => {
  const pending = deferred();
  const events = [];
  const controller = new CameraStreamLifecycle({ mediaDevices: { getUserMedia: () => pending.promise }, onStream: (stream) => events.push(stream) });
  const initialization = controller.start({ video: true });
  controller.dispose();
  const late = fakeStream();
  pending.resolve(late.stream);
  assert.equal(await initialization, null);
  assert.equal(late.stopped(), 1);
  assert.deepEqual(events, [null]);
  assert.equal(controller.isActive(late.stream), false);

  const active = fakeStream();
  const stoppable = new CameraStreamLifecycle({ mediaDevices: { async getUserMedia() { return active.stream; } } });
  await stoppable.start({ video: true });
  stoppable.stop();
  assert.equal(active.stopped(), 1);
});

test('camera selection change invalidates and releases an obsolete pending stream', async () => {
  const firstPending = deferred();
  const second = fakeStream();
  let request = 0;
  const lifecycle = new CameraStreamLifecycle({ mediaDevices: {
    getUserMedia() {
      request += 1;
      return request === 1 ? firstPending.promise : Promise.resolve(second.stream);
    },
  } });

  const firstStart = lifecycle.start({ video: { deviceId: { exact: 'camera-a' } } });
  const secondStart = lifecycle.start({ video: { deviceId: { exact: 'camera-b' } } });
  assert.equal(await secondStart, second.stream);
  const obsolete = fakeStream();
  firstPending.resolve(obsolete.stream);
  assert.equal(await firstStart, null);
  assert.equal(obsolete.stopped(), 1);
  assert.equal(second.stopped(), 0);
  lifecycle.dispose();
  assert.equal(second.stopped(), 1);
});

test('permission denial is surfaced and a later retry can acquire a stream', async () => {
  const granted = fakeStream();
  let calls = 0;
  const controller = new CameraStreamLifecycle({ mediaDevices: { async getUserMedia() {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    return granted.stream;
  } } });
  await assert.rejects(controller.start({ video: true }), { name: 'NotAllowedError' });
  assert.equal(await controller.start({ video: true }), granted.stream);
  assert.equal(controller.isActive(granted.stream), true);
  controller.dispose();
  assert.equal(granted.stopped(), 1);
});
