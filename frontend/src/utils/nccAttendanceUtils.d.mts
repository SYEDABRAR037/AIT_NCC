export function nccDateInputValue(now?: Date): string;
export function normalizeClosedAttendanceSummary(
  summary?: { expected?: number; present?: number; absent?: number; excused?: number; excusedCount?: number },
  fallback?: { expected?: number; present?: number },
): { expected: number; present: number; absent: number; excused: number };
