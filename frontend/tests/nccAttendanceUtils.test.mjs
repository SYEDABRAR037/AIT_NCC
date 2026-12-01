import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { aggregateAttendanceCounts, attendanceMarkFeedback, nccDateInputValue, normalizeClosedAttendanceSummary } from '../src/utils/nccAttendanceUtils.mjs';

assert.equal(nccDateInputValue(new Date('2026-11-30T18:29:59.999Z')), '2026-11-30');
assert.equal(nccDateInputValue(new Date('2026-11-30T18:30:00.000Z')), '2026-12-01');

const immediateClose = normalizeClosedAttendanceSummary({
  expected: 3,
  present: 1,
  absent: 1,
  excusedCount: 1,
});
assert.deepEqual(immediateClose, { expected: 3, present: 1, absent: 1, excused: 1 });

assert.deepEqual(aggregateAttendanceCounts({ PRESENT: 2, MANUAL_PRESENT: 3, ABSENT: 2, EXCUSED: 1, PENDING: 1, PENDING_REVIEW: 1 }), {
  total: 10, expected: 9, present: 5, absent: 2, excused: 1, pending: 2, percentage: 56,
});
assert.match(attendanceMarkFeedback({ data: { code: 'CORRECTION_REASON_REQUIRED' } }), /8 characters/);
assert.match(attendanceMarkFeedback({ data: { code: 'APPROVED_LEAVE' } }), /approved leave/);
assert.match(attendanceMarkFeedback({ status: 503, data: {} }), /temporarily unavailable/);

const modalSource = await readFile(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const scannerSource = await readFile(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
const roleShellSource = await readFile(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');
assert.match(modalSource, /normalizeClosedAttendanceSummary\(data\?\.summary, stats\)/);
assert.match(modalSource, /\.\.\.finalSummary/);
assert.match(modalSource, /if \(ok && data\?\.success\)/);
assert.match(modalSource, /attendanceMarkFeedback\(\{ status, data \}\)/);
assert.match(modalSource, /correctionReason/);
assert.match(scannerSource, /if \(res\.ok && res\.data\?\.success\)/);
assert.match(scannerSource, /finally \{\s*setBusyAction\(false\)/);
assert.match(scannerSource, /await refreshLiveData\(\)/);
assert.match(scannerSource, /SESSION_PAUSED/);
assert.match(roleShellSource, /attendanceMarkFeedback\(\{ status: responseStatus, data \}\)/);
assert.match(roleShellSource, /Enter the reason for correcting this attendance record/);

console.log('[PASS] NCC date defaults respect the Asia/Kolkata midnight boundary.');
console.log('[PASS] Immediate close summaries map the API excusedCount into the displayed excused count.');
