import assert from 'node:assert/strict';
import test from 'node:test';
import { stopMediaStreamTracks } from './stopMediaStreamTracks.mjs';

test('End Attendance cleanup stops every audio and video track', () => {
  const stopped = [];
  const stream = { getTracks: () => [
    { kind: 'video', stop: () => stopped.push('video') },
    { kind: 'audio', stop: () => stopped.push('audio') },
    { kind: 'video', stop: () => stopped.push('second-video') },
  ] };
  assert.equal(stopMediaStreamTracks(stream), 3);
  assert.deepEqual(stopped, ['video', 'audio', 'second-video']);
});

test('camera cleanup tolerates a missing stream', () => {
  assert.equal(stopMediaStreamTracks(null), 0);
});
