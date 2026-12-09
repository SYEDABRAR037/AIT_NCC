/** NCC calendar dates are interpreted in Indian Standard Time. Date-only values
 * are stored as UTC-midnight timestamps so the calendar label is preserved. */
const NCC_TIME_ZONE = 'Asia/Kolkata';
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_WITH_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

function nccDateKeyFromInstant(value: Date): string {
  if (Number.isNaN(value.getTime())) throw new RangeError('Invalid NCC calendar date.');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NCC_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

/** Normalize a date-only value to the UTC-midnight date-only storage convention. */
export function normalizeNccDateOnly(value: Date | string): Date {
  let dateKey: string;
  if (typeof value === 'string' && DATE_ONLY_PATTERN.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new RangeError('Invalid NCC calendar date.');
    }
    dateKey = value;
  } else {
    if (typeof value === 'string' && !ISO_TIMESTAMP_WITH_ZONE_PATTERN.test(value)) {
      if (/^\d{4}-\d{2}-\d{2}[T ]/i.test(value)) {
        throw new RangeError('Date-time values must include an explicit timezone offset or Z.');
      }
      throw new RangeError('Enter a YYYY-MM-DD date or an ISO timestamp with an explicit timezone.');
    }
    if (typeof value === 'string') {
      const timestampDate = value.slice(0, 10);
      const parsedDate = new Date(`${timestampDate}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== timestampDate) {
        throw new RangeError('Invalid NCC calendar date.');
      }
    }
    const instant = value instanceof Date ? value : new Date(value);
    dateKey = nccDateKeyFromInstant(instant);
  }
  return new Date(`${dateKey}T00:00:00.000Z`);
}

/** Return inclusive UTC storage bounds for one Asia/Kolkata calendar date. */
export function nccCalendarDayBounds(value: Date | string): { start: Date; end: Date } {
  const start = normalizeNccDateOnly(value);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1) };
}

/**
 * Bounds for legacy session timestamps stored as UTC wall-clock values in the
 * Prisma DateTime column. The partial unique index interprets those values as
 * UTC before mapping to Asia/Kolkata, so its calendar day begins at 18:30Z on
 * the previous UTC date.
 */
export function nccCalendarTimestampBounds(value: Date | string): { start: Date; end: Date } {
  const calendarDate = normalizeNccDateOnly(value);
  const istOffsetMs = 330 * 60 * 1000;
  const start = new Date(calendarDate.getTime() - istOffsetMs);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1) };
}
