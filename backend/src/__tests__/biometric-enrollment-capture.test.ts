import assert from 'node:assert/strict';
import { configuredEnrollmentSampleCount, enrollmentPoseSequence, isExpectedEnrollmentPose } from '../services/biometricEnrollmentCapture.service';

assert.equal(configuredEnrollmentSampleCount(undefined), 3);
assert.equal(configuredEnrollmentSampleCount('3'), 3);
assert.equal(configuredEnrollmentSampleCount('5'), 5);
assert.deepEqual(enrollmentPoseSequence(3), ['FRONT', 'FRONT', 'FRONT']);
assert.deepEqual(enrollmentPoseSequence(4), ['FRONT', 'FRONT', 'FRONT', 'FRONT']);
assert.deepEqual(enrollmentPoseSequence(5), ['FRONT', 'FRONT', 'FRONT', 'FRONT', 'FRONT']);
assert.equal(isExpectedEnrollmentPose(2, 'FRONT', 3), true);
assert.equal(isExpectedEnrollmentPose(2, 'RIGHT', 3), false);
for (const invalid of ['2', '6', '3.5', 'NaN', '-1']) assert.throws(() => configuredEnrollmentSampleCount(invalid), /ENROLL_SAMPLE_COUNT/);
assert.throws(() => enrollmentPoseSequence(2), /sample count/);
console.log('[PASS] Enrollment sample count defaults to 3, accepts 3–5, and enforces the matching pose sequence.');
