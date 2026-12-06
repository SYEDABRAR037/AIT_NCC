import assert from 'node:assert/strict';
import { enrollmentCaptureProgress, enrollmentFailureMessage, enrollmentHoldProgress, enrollmentPoses, enrollmentSampleCount } from './faceEnrollmentCapture.mjs';

assert.equal(enrollmentSampleCount(undefined), 3);
assert.equal(enrollmentSampleCount(2), 3);
assert.deepEqual(enrollmentPoses(3).map((pose) => pose.key), ['FRONT', 'FRONT', 'FRONT']);
assert.deepEqual(enrollmentPoses(4).map((pose) => pose.key), ['FRONT', 'FRONT', 'FRONT', 'FRONT']);
assert.deepEqual(enrollmentPoses(5).map((pose) => pose.key), ['FRONT', 'FRONT', 'FRONT', 'FRONT', 'FRONT']);
assert.equal(enrollmentCaptureProgress(1, 3, 50), 50);
assert.equal(enrollmentCaptureProgress(3, 3, 100), 100);
assert.deepEqual(enrollmentHoldProgress(1000, 1999), { percent: 100, complete: false });
assert.deepEqual(enrollmentHoldProgress(1000, 2000), { percent: 100, complete: true });
for (const reason of ['FACE_BACKLIT', 'FACE_TOO_FAR', 'FACE_BLURRY', 'TURNED_TOO_FAR', 'LIVENESS_FAILED', 'MULTIPLE_FACES']) {
  assert.match(enrollmentFailureMessage(reason), /[A-Za-z]/);
  assert.doesNotMatch(enrollmentFailureMessage(reason), /not accepted \(/);
}
assert.match(enrollmentFailureMessage('FACE_BACKLIT'), /face the light/i);
console.log('[PASS] Enrollment sample count, pose sequence, progress and plain-language rejection guidance.');
