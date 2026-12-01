import './test-isolation-guard';
import assert from 'node:assert/strict';
import { aggregateAttendanceStatuses, isPresentAttendanceStatus } from '../services/attendanceSessionControl.service';
import { getPerformanceDateRange } from '../controllers/performance.controller';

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
assert.deepEqual(getPerformanceDateRange('MONTHLY', '2026-11-30T18:30:00Z'), {
  start: new Date('2026-12-01T00:00:00.000Z'),
  end: new Date('2027-01-01T00:00:00.000Z'),
});
assert.deepEqual(getPerformanceDateRange('QUARTERLY', '2026-12-01'), {
  start: new Date('2026-10-01T00:00:00.000Z'),
  end: new Date('2027-01-01T00:00:00.000Z'),
});

console.log('[PASS] Attendance summaries count manual present, exclude excused from expected, and retain pending without calling it absent.');
