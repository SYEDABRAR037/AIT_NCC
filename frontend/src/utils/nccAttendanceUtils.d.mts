export function nccDateInputValue(now?: Date): string;
export function normalizeClosedAttendanceSummary(
  summary?: { expected?: number; present?: number; absent?: number; excused?: number; excusedCount?: number },
  fallback?: { expected?: number; present?: number },
): { expected: number; present: number; absent: number; excused: number };
export function aggregateAttendanceCounts(counts?: Record<string, number>): {
  total: number; expected: number; present: number; absent: number; excused: number; pending: number; percentage: number;
};
export function attendanceMarkFeedback(input?: { status?: number; data?: { code?: string; message?: string } }): string;
