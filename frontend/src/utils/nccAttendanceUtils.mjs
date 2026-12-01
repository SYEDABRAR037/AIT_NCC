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
