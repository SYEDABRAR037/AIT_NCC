export type WingCategory = 'HIS_SWS' | 'HER_SWS' | 'UNASSIGNED';

export interface ReportCadetLike {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber?: string | null;
  platoonName?: string | null;
  wingCategory?: string | null;
  cadetCategory?: 'SW' | 'SD' | null;
}

export interface ReportAttendanceRecordLike {
  id?: string;
  cadetId: string;
  status: string;
  verificationMethod?: string | null;
  verificationStatus?: string | null;
  confidenceScore?: number | null;
  verifiedBy?: string | null;
  correctionReason?: string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

export interface ReportCadetRow {
  cadetId: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string | null;
  platoonName: string;
  category: WingCategory;
  categoryLabel: string;
  cadetCategory: 'SW' | 'SD' | null;
  cadetCategoryLabel: string;
  status: string;
  verificationMethod: string | null;
  markedAt: string | null;
  attendanceTime: string | null;
  correctionReason: string | null;
}

export interface CategoryBreakdownSummary {
  totalRoster: number;
  eligible: number;
  total: number;
  present: number;
  manualPresent: number;
  absent: number;
  excused: number;
  pending: number;
  pendingReview: number;
  percentage: number;
}

export const DEFAULT_OPERATOR_LOCK_TTL_MS = 5 * 60_000;

export function mayReleaseScannerLease(role: string, userId: string, holderId: string | null | undefined): boolean {
  return role === 'ADMIN_ANO' || Boolean(holderId && holderId === userId);
}

export function formatScannerLeaseConflict(holder: { fullName?: string | null; role?: string | null } | null, expiresAt?: Date | null): string {
  const operator = holder?.fullName || 'another operator';
  const role = holder?.role ? ` (${holder.role})` : '';
  const expiry = expiresAt
    ? `${expiresAt <= new Date() ? 'expired' : 'expires'} ${expiresAt.toISOString()}`
    : 'expires at an unknown time';
  return `Scanner is held by ${operator}${role}; lease ${expiry}.`;
}

export function isOperatorLockHeldByOther(params: {
  activeOperatorId?: string | null;
  operatorLockExpiresAt?: Date | null;
  callerUserId: string;
  now?: Date;
}): boolean {
  const { activeOperatorId, operatorLockExpiresAt, callerUserId } = params;
  const now = params.now ?? new Date();
  if (!activeOperatorId || activeOperatorId === callerUserId) return false;
  // A lock without an expiry is an abandoned legacy lease and must not block
  // an otherwise authorized operator from taking control.
  if (!operatorLockExpiresAt) return false;
  return operatorLockExpiresAt.getTime() > now.getTime();
}

/**
 * Classifies cadets strictly from explicitly established institutional `wingCategory`
 * (`HIS_SWS` | `HER_SWS`). Never infers category from ambiguous platoon names.
 */
export function resolveCadetWingCategory(cadet: {
  wingCategory?: string | null;
}): WingCategory {
  if (cadet.wingCategory === 'HIS_SWS') return 'HIS_SWS';
  if (cadet.wingCategory === 'HER_SWS') return 'HER_SWS';
  return 'UNASSIGNED';
}

export function formatCategoryLabel(category: WingCategory): string {
  if (category === 'HIS_SWS') return 'His-SWS';
  if (category === 'HER_SWS') return 'Her-SWS';
  return 'Unassigned';
}

function formatCadetCategoryLabel(category: 'SW' | 'SD' | null | undefined): string {
  return category === 'SW' ? 'Senior Wing' : category === 'SD' ? 'Senior Division' : 'Unclassified';
}

export function isPresentAttendanceStatus(status: string | null | undefined): boolean {
  return status === 'PRESENT' || status === 'MANUAL_PRESENT';
}

export interface AttendanceStatusAggregate {
  total: number;
  present: number;
  absent: number;
  excused: number;
  pending: number;
  pendingReview: number;
  expected: number;
  percentage: number;
}

/** One rule for persisted attendance summaries: excused records do not reduce attendance,
 * while unresolved records remain visible but are never counted as absences. */
export function aggregateAttendanceStatuses(statuses: readonly string[]): AttendanceStatusAggregate {
  const present = statuses.filter(isPresentAttendanceStatus).length;
  const absent = statuses.filter((status) => status === 'ABSENT').length;
  const excused = statuses.filter((status) => status === 'EXCUSED').length;
  const pendingReview = statuses.filter((status) => status === 'PENDING_REVIEW').length;
  const pending = statuses.filter((status) => status === 'PENDING' || status === 'PENDING_REVIEW').length;
  const total = statuses.length;
  const expected = Math.max(0, total - excused);
  return {
    total,
    present,
    absent,
    excused,
    pending,
    pendingReview,
    expected,
    percentage: expected > 0 ? Math.round((present / expected) * 10000) / 100 : 0,
  };
}

function summarizeRows(rows: ReportCadetRow[]): CategoryBreakdownSummary {
  const presentOnly = rows.filter((r) => r.status === 'PRESENT').length;
  const manualPresent = rows.filter((r) => r.status === 'MANUAL_PRESENT').length;
  const present = presentOnly + manualPresent;
  const excused = rows.filter((r) => r.status === 'EXCUSED').length;
  const absent = rows.filter((r) => r.status === 'ABSENT').length;
  const pendingReview = rows.filter((r) => r.status === 'PENDING_REVIEW').length;
  const pending = rows.filter((r) => r.status === 'PENDING' || r.status === 'PENDING_REVIEW').length;
  const totalRoster = rows.length;
  const eligible = Math.max(0, totalRoster - excused);
  const percentage = eligible > 0 ? Math.round((present / eligible) * 10000) / 100 : 0;

  return {
    totalRoster,
    eligible,
    total: eligible,
    present,
    manualPresent,
    absent,
    excused,
    pending,
    pendingReview,
    percentage,
  };
}

export function computeSessionAttendanceReport(params: {
  reportingRoster: ReportCadetLike[];
  attendanceRecords: ReportAttendanceRecordLike[];
  approvedLeaveCadetIds?: Set<string>;
  isClosed?: boolean;
  extraCadetsById?: Map<string, ReportCadetLike>;
}): {
  totals: {
    totalRoster: number;
    eligible: number;
    expected: number;
    totalEligible: number;
    present: number;
    manualPresent: number;
    totalPresent: number;
    absent: number;
    totalAbsent: number;
    excused: number;
    totalExcused: number;
    pending: number;
    pendingReviewCount: number;
    attendancePercentage: number;
    percentage: number;
  };
  platoonBreakdown: Array<{ platoon: string; platoonName: string } & CategoryBreakdownSummary>;
  hisSws: CategoryBreakdownSummary & { cadets: ReportCadetRow[] };
  herSws: CategoryBreakdownSummary & { cadets: ReportCadetRow[] };
  unassigned: CategoryBreakdownSummary & { cadets: ReportCadetRow[] };
  swSd: {
    complete: boolean;
    unclassified: number;
    unclassifiedPresent: number;
    totalPresent: number;
    seniorWing: CategoryBreakdownSummary;
    seniorDivision: CategoryBreakdownSummary;
  };
  cadetRows: ReportCadetRow[];
} {
  const recordsByCadetId = new Map<string, ReportAttendanceRecordLike>();
  for (const record of params.attendanceRecords) {
    recordsByCadetId.set(record.cadetId, record);
  }

  const combinedCadets = new Map<string, ReportCadetLike>();
  for (const cadet of params.reportingRoster) {
    combinedCadets.set(cadet.id, cadet);
  }
  if (params.extraCadetsById) {
    for (const [id, cadet] of params.extraCadetsById.entries()) {
      if (!combinedCadets.has(id)) combinedCadets.set(id, cadet);
    }
  }

  const approvedLeaveIds = params.approvedLeaveCadetIds || new Set<string>();
  const isClosed = Boolean(params.isClosed);
  const cadetRows: ReportCadetRow[] = [];

  for (const cadet of combinedCadets.values()) {
    const rec = recordsByCadetId.get(cadet.id);
    const category = resolveCadetWingCategory(cadet);

    // Existing PRESENT / MANUAL_PRESENT takes precedence over subsequently approved leave.
    let status: string;
    let verificationMethod: string | null;
    if (rec && isPresentAttendanceStatus(rec.status)) {
      status = rec.status;
      verificationMethod = rec.verificationMethod || 'MANUAL_AUDITED';
    } else if (!isClosed && approvedLeaveIds.has(cadet.id)) {
      status = 'EXCUSED';
      verificationMethod = 'APPROVED_LEAVE';
    } else if (rec) {
      status = rec.status;
      verificationMethod = rec.verificationMethod || (rec.status === 'EXCUSED' ? 'APPROVED_LEAVE' : null);
    } else {
      status = isClosed ? 'ABSENT' : 'PENDING';
      verificationMethod = isClosed ? 'NO_ATTENDANCE' : null;
    }

    const timeVal = rec?.updatedAt || rec?.createdAt || null;
    const isoTime = timeVal ? new Date(timeVal).toISOString() : null;

    cadetRows.push({
      cadetId: cadet.id,
      fullName: cadet.fullName,
      regimentalNumber: cadet.regimentalNumber,
      collegeRollNumber: cadet.collegeRollNumber ?? null,
      platoonName: cadet.platoonName || 'Unassigned',
      category,
      categoryLabel: formatCategoryLabel(category),
      cadetCategory: cadet.cadetCategory === 'SW' || cadet.cadetCategory === 'SD' ? cadet.cadetCategory : null,
      cadetCategoryLabel: formatCadetCategoryLabel(cadet.cadetCategory),
      status,
      verificationMethod,
      markedAt: isoTime,
      attendanceTime: isoTime,
      correctionReason: rec?.correctionReason ?? null,
    });
  }

  cadetRows.sort((a, b) => a.fullName.localeCompare(b.fullName));

  const overall = summarizeRows(cadetRows);

  const byPlatoon = new Map<string, ReportCadetRow[]>();
  for (const row of cadetRows) {
    const list = byPlatoon.get(row.platoonName) || [];
    list.push(row);
    byPlatoon.set(row.platoonName, list);
  }

  const platoonBreakdown = Array.from(byPlatoon.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([platoon, rows]) => ({
      platoon,
      platoonName: platoon,
      ...summarizeRows(rows),
    }));

  const hisRows = cadetRows.filter((r) => r.category === 'HIS_SWS');
  const herRows = cadetRows.filter((r) => r.category === 'HER_SWS');
  const unassignedRows = cadetRows.filter((r) => r.category === 'UNASSIGNED');
  const swRows = cadetRows.filter((row) => row.cadetCategory === 'SW');
  const sdRows = cadetRows.filter((row) => row.cadetCategory === 'SD');
  const unclassifiedRows = cadetRows.filter((row) => row.cadetCategory === null);

  return {
    totals: {
      totalRoster: overall.totalRoster,
      eligible: overall.eligible,
      expected: overall.eligible,
      totalEligible: overall.eligible,
      present: overall.present,
      manualPresent: overall.manualPresent,
      totalPresent: overall.present,
      absent: overall.absent,
      totalAbsent: overall.absent,
      excused: overall.excused,
      totalExcused: overall.excused,
      pending: overall.pending,
      pendingReviewCount: overall.pendingReview,
      attendancePercentage: overall.percentage,
      percentage: overall.percentage,
    },
    platoonBreakdown,
    hisSws: {
      ...summarizeRows(hisRows),
      cadets: hisRows,
    },
    herSws: {
      ...summarizeRows(herRows),
      cadets: herRows,
    },
    unassigned: {
      ...summarizeRows(unassignedRows),
      cadets: unassignedRows,
    },
    swSd: {
      complete: unclassifiedRows.length === 0,
      unclassified: unclassifiedRows.length,
      unclassifiedPresent: summarizeRows(unclassifiedRows).present,
      totalPresent: overall.present,
      seniorWing: summarizeRows(swRows),
      seniorDivision: summarizeRows(sdRows),
    },
    cadetRows,
  };
}
