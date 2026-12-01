import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { getAttendanceSessionReport, getSessionEligibleCadets, getSessionLiveStats, endAttendanceSession } from '../controllers/attendance.controller';
import * as attendanceNotifications from '../services/attendanceNotification.service';
import { nccCalendarDayBounds, nccCalendarTimestampBounds, normalizeNccDateOnly } from '../services/nccCalendarDate.service';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

const date = new Date('2026-11-29T12:00:00.000Z');
const admin = { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' };
const cadets = [
  { id: 'present', fullName: 'Present Cadet', regimentalNumber: 'TEST-PRESENT', collegeRollNumber: null, platoonName: 'Alpha', phone: null, role: 'CADET', status: 'ACTIVE' },
  { id: 'absent', fullName: 'Absent Cadet', regimentalNumber: 'TEST-ABSENT', collegeRollNumber: null, platoonName: 'Alpha', phone: null, role: 'CADET', status: 'ACTIVE' },
  { id: 'leave-before', fullName: 'Leave Before Cadet', regimentalNumber: 'TEST-LEAVE-BEFORE', collegeRollNumber: null, platoonName: 'Alpha', phone: null, role: 'CADET', status: 'ACTIVE' },
  { id: 'leave-during', fullName: 'Leave During Cadet', regimentalNumber: 'TEST-LEAVE-DURING', collegeRollNumber: null, platoonName: 'Alpha', phone: null, role: 'CADET', status: 'ACTIVE' },
  { id: 'outside', fullName: 'Out of Scope Cadet', regimentalNumber: 'TEST-OUTSIDE', collegeRollNumber: null, platoonName: 'Bravo', phone: null, role: 'CADET', status: 'ACTIVE' },
];
const attendance = new Map<string, any>([['present', {
  id: 'attendance-present', sessionId: 'leave-session', cadetId: 'present', status: 'PRESENT',
  createdAt: date, verificationMethod: 'MANUAL_AUDITED', cadet: cadets[0],
}]]);
const approvedLeave = new Set<string>(['leave-before']);
const session: any = {
  id: 'leave-session', title: 'Synthetic Leave Reconciliation', activity: 'Synthetic test', date,
  status: 'ACTIVE', expectedCount: 3, presentCount: 1, absentCount: 0,
  targetPlatoon: 'Alpha', conductedBy: admin.id, creatorRole: 'ADMIN_ANO',
};

const original = {
  userFindMany: prisma.user.findMany,
  sessionFindUnique: prisma.trainingSession.findUnique,
  sessionFindFirst: prisma.trainingSession.findFirst,
  sessionUpdateMany: prisma.trainingSession.updateMany,
  sessionUpdate: prisma.trainingSession.update,
  attendanceFindMany: prisma.trainingAttendance.findMany,
  attendanceUpsert: prisma.trainingAttendance.upsert,
  leaveFindFirst: prisma.leave.findFirst,
  leaveFindMany: prisma.leave.findMany,
  auditCreate: prisma.auditLog.create,
  transaction: prisma.$transaction,
  absentNotifications: attendanceNotifications.triggerAbsentAttendanceNotifications,
  seniorAssignments: prisma.seniorAssignment.findMany,
};

function attendanceRows(where: any) {
  return [...attendance.values()].filter((row) => row.sessionId === where.sessionId
    && (!where.cadetId?.in || where.cadetId.in.includes(row.cadetId))
    && (!where.status || (typeof where.status === 'string' ? row.status === where.status : Array.isArray(where.status?.in) && where.status.in.includes(row.status)))
    && (!where.cadet?.is?.platoonName || row.cadet.platoonName === where.cadet.is.platoonName));
}

async function run(): Promise<void> {
  const beforeIstMidnight = nccCalendarDayBounds(new Date('2026-11-30T18:29:59.999Z'));
  assert.equal(beforeIstMidnight.start.toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(beforeIstMidnight.end.toISOString(), '2026-11-30T23:59:59.999Z');
  const atIstMidnight = nccCalendarDayBounds(new Date('2026-11-30T18:30:00.000Z'));
  assert.equal(atIstMidnight.start.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(normalizeNccDateOnly('2026-12-01').toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(normalizeNccDateOnly('2024-02-29').toISOString(), '2024-02-29T00:00:00.000Z');
  assert.throws(() => normalizeNccDateOnly('2026-02-29'), /Invalid NCC calendar date/);
  assert.throws(() => normalizeNccDateOnly('2026-02-30'), /Invalid NCC calendar date/);
  assert.throws(() => normalizeNccDateOnly('2026-02-30T10:00:00Z'), /Invalid NCC calendar date/);
  assert.equal(normalizeNccDateOnly('2026-12-01T00:30:00+08:00').toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(normalizeNccDateOnly('2026-11-30T20:00:00-05:00').toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(normalizeNccDateOnly('2026-12-01T00:30:00Z').toISOString(), '2026-12-01T00:00:00.000Z');
  assert.throws(
    () => normalizeNccDateOnly('2026-12-01T00:30:00'),
    /must include an explicit timezone offset or Z/,
  );
  assert.equal(nccCalendarDayBounds(new Date('2026-04-30T18:29:59.999Z')).start.toISOString(), '2026-04-30T00:00:00.000Z');
  assert.equal(nccCalendarDayBounds(new Date('2026-04-30T18:30:00.000Z')).start.toISOString(), '2026-05-01T00:00:00.000Z');
  const beforeYearRollover = nccCalendarDayBounds(new Date('2026-12-31T18:29:59.999Z'));
  assert.equal(beforeYearRollover.start.toISOString(), '2026-12-31T00:00:00.000Z');
  const atYearRollover = nccCalendarDayBounds(new Date('2026-12-31T18:30:00.000Z'));
  assert.equal(atYearRollover.start.toISOString(), '2027-01-01T00:00:00.000Z');
  const legacySessionBounds = nccCalendarTimestampBounds('2026-12-01');
  assert.equal(legacySessionBounds.start.toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(legacySessionBounds.end.toISOString(), '2026-12-01T18:29:59.999Z');

  (prisma.user as any).findMany = async ({ where }: any) => cadets.filter((cadet) =>
    cadet.role === where.role
    && where.status.in.includes(cadet.status)
    && (!where.platoonName || cadet.platoonName === where.platoonName)
    && (!where.id?.in || where.id.in.includes(cadet.id))
    && (!where.leaves?.none || !approvedLeave.has(cadet.id))).map((cadet) => ({
      ...cadet,
      trainingAttendances: [...attendance.values()].filter((row) => row.cadetId === cadet.id && row.sessionId === session.id),
    }));
  (prisma.trainingSession as any).findUnique = async () => ({ ...session });
  (prisma.trainingSession as any).findFirst = async ({ where }: any) => {
    if (where.id !== session.id) return null;
    if (where.targetPlatoon?.in && !where.targetPlatoon.in.includes(session.targetPlatoon)) return null;
    if (where.OR && !where.OR.some((condition: any) => condition.targetPlatoon?.in?.includes(session.targetPlatoon))) return null;
    return { ...session };
  };
  (prisma.trainingAttendance as any).findMany = async ({ where }: any) => attendanceRows(where);
  (prisma.leave as any).findFirst = async ({ where }: any) => approvedLeave.has(where.cadetId) ? { id: `leave-${where.cadetId}`, reason: 'Synthetic approved leave' } : null;
  (prisma.leave as any).findMany = async ({ where }: any) => where.cadetId.in.filter((id: string) => approvedLeave.has(id)).map((cadetId: string) => ({ cadetId }));
  (prisma.seniorAssignment as any).findMany = async ({ where }: any) => where.seniorId === 'synthetic-senior' ? [{ cadetId: 'present' }] : [];
  (attendanceNotifications as any).triggerAbsentAttendanceNotifications = async () => ({ smsQueued: false, whatsappQueued: false });
  (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
    user: prisma.user,
    leave: prisma.leave,
    trainingAttendance: {
      findMany: async ({ where }: any) => attendanceRows(where),
      upsert: async ({ where, create, update }: any) => {
        const existing = attendance.get(where.sessionId_cadetId.cadetId);
        const row = { ...(existing || create), ...(existing ? update : {}), id: existing?.id || `attendance-${where.sessionId_cadetId.cadetId}`, sessionId: where.sessionId_cadetId.sessionId, cadetId: where.sessionId_cadetId.cadetId, cadet: cadets.find((cadet) => cadet.id === where.sessionId_cadetId.cadetId) };
        attendance.set(row.cadetId, row);
        return row;
      },
    },
    trainingSession: {
      updateMany: async ({ where, data }: any) => {
        if (session.id !== where.id || !where.status.in.includes(session.status)) return { count: 0 };
        Object.assign(session, data);
        return { count: 1 };
      },
      findUnique: async () => ({ ...session }),
      update: async ({ data }: any) => { Object.assign(session, data); return { ...session }; },
    },
    auditLog: { create: async () => ({ id: 'synthetic-audit' }) },
  });

  try {
    // Approved before session creation is excluded from the mark-present roster.
    const markableBefore = response();
    await getSessionEligibleCadets({ params: { sessionId: session.id }, user: admin } as any, markableBefore as any);
    assert.equal(markableBefore.statusCode, 200);
    assert.deepEqual(markableBefore.body.cadets.map((cadet: any) => cadet.id).sort(), ['absent', 'leave-during', 'present']);

    // An already recorded PRESENT mark wins if leave is approved afterward.
    approvedLeave.add('present');
    // A leave approved while the session is open immediately removes that cadet
    // from manual marking, while closure still includes the cadet in reporting.
    approvedLeave.add('leave-during');
    const markableDuring = response();
    await getSessionEligibleCadets({ params: { sessionId: session.id }, user: admin } as any, markableDuring as any);
    assert.equal(markableDuring.statusCode, 200);
    assert(!markableDuring.body.cadets.some((cadet: any) => cadet.id === 'leave-during'));
    const openReport = response();
    await getAttendanceSessionReport({ params: { sessionId: session.id }, user: admin } as any, openReport as any);
    assert.equal(openReport.statusCode, 200);
    assert.equal(openReport.body.report.records.find((row: any) => row.cadetId === 'leave-during')?.status, 'EXCUSED');
    assert.deepEqual({
      eligible: openReport.body.report.counts.eligible,
      present: openReport.body.report.counts.present,
      excused: openReport.body.report.counts.excused,
      pending: openReport.body.report.counts.pending,
      percentage: openReport.body.report.counts.percentage,
    }, { eligible: 2, present: 1, excused: 2, pending: 1, percentage: 50 });
    const liveStats = response();
    await getSessionLiveStats({ params: { sessionId: session.id }, user: admin } as any, liveStats as any);
    assert.equal(liveStats.statusCode, 200);
    assert.deepEqual(liveStats.body.stats, { expected: 2, present: 1, excused: 2, remaining: 1 });

    const closed = response();
    await endAttendanceSession({ params: { sessionId: session.id }, user: admin } as any, closed as any);
    assert.equal(closed.statusCode, 200);
    assert.deepEqual(closed.body.summary, {
      expected: 2, totalRoster: 4, present: 1, absent: 1, totalAbsent: 1,
      excused: 2, unexcusedCount: 1, excusedCount: 2,
      absentNotifications: { smsQueued: 1, whatsappQueued: 1 },
    });
    assert.equal(session.expectedCount, 2);
    assert.equal(session.presentCount, 1);
    assert.equal(session.absentCount, 1);
    assert.equal(attendance.get('leave-before')?.status, 'EXCUSED');
    assert.equal(attendance.get('leave-during')?.status, 'EXCUSED');
    assert.equal(attendance.get('absent')?.status, 'ABSENT');
    assert.equal(attendance.get('present')?.status, 'PRESENT');

    // The closed report is derived from persisted session attendance, and keeps
    // the closure totals stable on a fresh read.
    const report = response();
    await getAttendanceSessionReport({ params: { sessionId: session.id }, user: admin } as any, report as any);
    assert.equal(report.statusCode, 200);
    assert.deepEqual({
      totalRoster: report.body.report.counts.totalRoster,
      eligible: report.body.report.counts.eligible,
      expected: report.body.report.counts.expected,
      present: report.body.report.counts.present,
      absent: report.body.report.counts.absent,
      excused: report.body.report.counts.excused,
      percentage: report.body.report.counts.percentage,
    }, { totalRoster: 4, eligible: 2, expected: 2, present: 1, absent: 1, excused: 2, percentage: 50 });
    assert.deepEqual(report.body.report.records.map((row: any) => [row.cadetId, row.status]).sort(), [
      ['absent', 'ABSENT'], ['leave-before', 'EXCUSED'], ['leave-during', 'EXCUSED'], ['present', 'PRESENT'],
    ]);

    // A Senior report may include only the currently assigned cadet, even when
    // other cadets have attendance rows for the same session.
    session.status = 'CLOSED';
    session.targetPlatoon = 'Alpha';
    session.id = 'scoped-session';
    attendance.set('outside', {
      id: 'attendance-outside', sessionId: 'scoped-session', cadetId: 'outside', status: 'ABSENT',
      createdAt: date, verificationMethod: 'NO_ATTENDANCE', cadet: cadets[4],
    });
    attendance.set('present', { ...attendance.get('present'), sessionId: 'scoped-session' });
    (prisma.user as any).findMany = async ({ where, select }: any) => {
      if (select?.platoonName) return where.id.in.map((id: string) => ({ platoonName: cadets.find((cadet) => cadet.id === id)?.platoonName }));
      return cadets.filter((cadet) => cadet.role === where.role && where.status.in.includes(cadet.status)
        && (!where.platoonName || cadet.platoonName === where.platoonName)
        && (!where.id?.in || where.id.in.includes(cadet.id))).map((cadet) => ({
          ...cadet,
          trainingAttendances: [...attendance.values()].filter((row) => row.cadetId === cadet.id && row.sessionId === session.id),
        }));
    };
    const scopedReport = response();
    await getAttendanceSessionReport({ params: { sessionId: session.id }, user: { id: 'synthetic-senior', role: 'SENIOR' } } as any, scopedReport as any);
    assert.equal(scopedReport.statusCode, 200);
    assert.deepEqual(scopedReport.body.report.records.map((row: any) => row.cadetId), ['present']);
    assert(!JSON.stringify(scopedReport.body).includes('outside'));

    console.log('[PASS] Approved leave before and during an open session remains unmarkable, is reconciled as EXCUSED, and appears in fresh reports with consistent totals.');
    console.log('[PASS] Reporting roster and counts remain limited to the caller\'s current cadet scope.');
  } finally {
    (prisma.user as any).findMany = original.userFindMany;
    (prisma.trainingSession as any).findUnique = original.sessionFindUnique;
    (prisma.trainingSession as any).findFirst = original.sessionFindFirst;
    (prisma.trainingSession as any).updateMany = original.sessionUpdateMany;
    (prisma.trainingSession as any).update = original.sessionUpdate;
    (prisma.trainingAttendance as any).findMany = original.attendanceFindMany;
    (prisma.trainingAttendance as any).upsert = original.attendanceUpsert;
    (prisma.leave as any).findFirst = original.leaveFindFirst;
    (prisma.leave as any).findMany = original.leaveFindMany;
    (prisma.auditLog as any).create = original.auditCreate;
    (prisma as any).$transaction = original.transaction;
    (attendanceNotifications as any).triggerAbsentAttendanceNotifications = original.absentNotifications;
    (prisma.seniorAssignment as any).findMany = original.seniorAssignments;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
