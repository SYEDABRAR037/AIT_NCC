const NCC_TIME_ZONE = 'Asia/Kolkata';

export function nccDateInputValue(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NCC_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function normalizeClosedAttendanceSummary(summary = {}, fallback = {}) {
  return {
    expected: Number(summary.expected ?? fallback.expected ?? 0),
    present: Number(summary.present ?? fallback.present ?? 0),
    absent: Number(summary.absent ?? 0),
    excused: Number(summary.excused ?? summary.excusedCount ?? 0),
  };
}

export function aggregateAttendanceCounts(counts = {}) {
  const present = Number(counts.PRESENT || 0) + Number(counts.MANUAL_PRESENT || 0);
  const absent = Number(counts.ABSENT || 0);
  const excused = Number(counts.EXCUSED || 0);
  const pending = Number(counts.PENDING || 0) + Number(counts.PENDING_REVIEW || 0);
  const total = Object.values(counts).reduce((sum, count) => sum + (Number(count) || 0), 0);
  const expected = Math.max(0, total - excused);
  return { total, expected, present, absent, excused, pending, percentage: expected ? Math.round((present / expected) * 100) : 0 };
}

export function attendanceMarkFeedback({ status, data } = {}) {
  const messages = {
    ALREADY_MARKED: 'This cadet is already recorded as present for this session.',
    CORRECTION_REASON_REQUIRED: 'Enter a correction reason of at least 8 characters, then try again.',
    APPROVED_LEAVE: 'This cadet has approved leave for the session date and cannot be marked present.',
    SESSION_NOT_ACTIVE: 'This session is paused or closed. Resume it explicitly before marking attendance.',
    SESSION_NOT_VISIBLE: 'This session is no longer in your authorized scope. Refresh the session list.',
    NOT_ELIGIBLE: 'This cadet is outside your current assigned attendance scope.',
    CADET_NOT_ELIGIBLE: 'This cadet is no longer active or eligible for this session.',
    SESSION_CONCURRENT_UPDATE: 'The session changed while saving. Refresh and try again.',
  };
  const code = data?.code;
  if (code && messages[code]) return messages[code];
  if (status === 403) return data?.message || 'You are not authorized to mark this cadet in the current scope.';
  if (status >= 500) return 'The attendance service is temporarily unavailable. Try again shortly.';
  return data?.message || 'Attendance could not be recorded. Check the session and try again.';
}
