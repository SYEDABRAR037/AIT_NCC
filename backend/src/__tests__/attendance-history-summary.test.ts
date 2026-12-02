import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { getAttendanceHistory } from '../controllers/attendanceLifecycle.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const original = {
    seniorAssignments: prisma.seniorAssignment.findMany,
    userFindMany: prisma.user.findMany,
    sessionFindMany: prisma.trainingSession.findMany,
    leaveFindMany: prisma.leave.findMany,
  };
  try {
    (prisma.seniorAssignment as any).findMany = async () => [{ cadetId: 'cadet-a' }, { cadetId: 'cadet-b' }];
    (prisma.user as any).findMany = async ({ where, select }: any) => {
      if (where.id?.in && !select.fullName) return [{ platoonName: 'Alpha' }, { platoonName: 'Alpha' }];
      if (where.role === 'CADET') return [
        { id: 'cadet-a', fullName: 'Synthetic A', regimentalNumber: 'TEST-A', collegeRollNumber: null, platoonName: 'Alpha', wingCategory: null },
        { id: 'cadet-b', fullName: 'Synthetic B', regimentalNumber: 'TEST-B', collegeRollNumber: null, platoonName: 'Alpha', wingCategory: null },
      ];
      return [];
    };
    (prisma.trainingSession as any).findMany = async () => [{
      id: 'session-a', title: 'Synthetic Fall-In', activity: 'Parade', targetPlatoon: 'Unit Contingent',
      location: 'Synthetic Ground', timing: '0600', startTime: '0600', endTime: null, notes: null,
      date: new Date('2026-12-01T00:00:00.000Z'), status: 'ACTIVE', expectedCount: 999,
      attendance: [
        { cadetId: 'cadet-a', status: 'MANUAL_PRESENT', verificationMethod: 'MANUAL_AUDITED', verificationStatus: 'VERIFIED', cadet: { id: 'cadet-a', fullName: 'Synthetic A', regimentalNumber: 'TEST-A', collegeRollNumber: null, platoonName: 'Alpha', wingCategory: null } },
        { cadetId: 'cadet-outside', status: 'ABSENT', verificationMethod: 'NO_ATTENDANCE', verificationStatus: 'FAILED', cadet: { id: 'cadet-outside', fullName: 'Out Of Scope', regimentalNumber: 'TEST-X', collegeRollNumber: null, platoonName: 'Bravo', wingCategory: null } },
      ],
    }];
    (prisma.leave as any).findMany = async () => [{
      cadetId: 'cadet-b', startDate: new Date('2026-12-01T00:00:00.000Z'), endDate: new Date('2026-12-01T23:59:59.999Z'),
    }];

    const res = response();
    await getAttendanceHistory({
      query: {}, user: { id: 'synthetic-senior', role: 'SENIOR' },
    } as any, res as any);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.history[0], {
      id: 'session-a', title: 'Synthetic Fall-In', activity: 'Parade', targetPlatoon: 'Unit Contingent',
      location: 'Synthetic Ground', timing: '0600', startTime: '0600', endTime: null, notes: null,
      date: new Date('2026-12-01T00:00:00.000Z'), status: 'ACTIVE',
      expectedCount: 1, totalRosterCount: 2, presentCount: 1, absentCount: 0,
      excusedCount: 1, pendingCount: 0, pendingReviewCount: 0, attendancePercentage: 100,
    });
    console.log('[PASS] Staff session history derives scoped totals from the live authorized roster, includes MANUAL_PRESENT, excludes leave, and ignores stored global expectedCount.');
  } finally {
    (prisma.seniorAssignment as any).findMany = original.seniorAssignments;
    (prisma.user as any).findMany = original.userFindMany;
    (prisma.trainingSession as any).findMany = original.sessionFindMany;
    (prisma.leave as any).findMany = original.leaveFindMany;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
