import './test-isolation-guard';
import assert from 'node:assert/strict';
import { aggregateAttendanceStatuses, isPresentAttendanceStatus } from '../services/attendanceSessionControl.service';

assert.equal(isPresentAttendanceStatus('PRESENT'), true);
assert.equal(isPresentAttendanceStatus('MANUAL_PRESENT'), true);
assert.deepEqual(aggregateAttendanceStatuses([
  'PRESENT', 'MANUAL_PRESENT', 'ABSENT', 'EXCUSED', 'PENDING', 'PENDING_REVIEW',
]), {
  total: 6,
  present: 2,
  absent: 1,
  excused: 1,
  pending: 2,
  pendingReview: 1,
  expected: 5,
  percentage: 40,
});
assert.deepEqual(aggregateAttendanceStatuses([]), {
  total: 0, present: 0, absent: 0, excused: 0, pending: 0, pendingReview: 0, expected: 0, percentage: 0,
});
console.log('[PASS] Attendance summaries count manual present, exclude excused from expected, and retain pending without calling it absent.');
