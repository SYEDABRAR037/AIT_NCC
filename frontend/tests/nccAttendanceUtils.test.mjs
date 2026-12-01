import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { nccDateInputValue, normalizeClosedAttendanceSummary } from '../src/utils/nccAttendanceUtils.mjs';

assert.equal(nccDateInputValue(new Date('2026-11-30T18:29:59.999Z')), '2026-11-30');
assert.equal(nccDateInputValue(new Date('2026-11-30T18:30:00.000Z')), '2026-12-01');

const immediateClose = normalizeClosedAttendanceSummary({
  expected: 3,
  present: 1,
  absent: 1,
  excusedCount: 1,
});
assert.deepEqual(immediateClose, { expected: 3, present: 1, absent: 1, excused: 1 });

const modalSource = await readFile(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
assert.match(modalSource, /normalizeClosedAttendanceSummary\(data\?\.summary, stats\)/);
assert.match(modalSource, /\.\.\.finalSummary/);

console.log('[PASS] NCC date defaults respect the Asia/Kolkata midnight boundary.');
console.log('[PASS] Immediate close summaries map the API excusedCount into the displayed excused count.');
