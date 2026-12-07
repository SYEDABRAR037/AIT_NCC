import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { endAttendanceSession, setAttendanceSessionPaused } from '../controllers/attendance.controller';
import { startAttendanceScanner } from '../controllers/attendanceLifecycle.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const original = {
    transaction: prisma.$transaction,
    sessionFindUnique: prisma.trainingSession.findUnique,
    sessionFindFirst: prisma.trainingSession.findFirst,
    sessionUpdateMany: prisma.trainingSession.updateMany,
    seniorAssignments: prisma.seniorAssignment.findMany,
    userFindMany: prisma.user.findMany,
  };
  try {
    let state = 'ACTIVE';
    const auditActions: string[] = [];
    const seniorTx = {
      seniorAssignment: { findMany: async () => [{ cadetId: 'synthetic-assigned-cadet' }] },
      user: {
        findMany: async ({ where }: any) => where.id?.in
          ? [{ platoonName: 'Alpha' }]
          : [{ id: 'synthetic-assigned-cadet' }],
      },
      trainingSession: {
        findUnique: async () => ({ id: 'shared-session', status: state, targetPlatoon: 'Unit Contingent' }),
        findFirst: async () => ({ id: 'shared-session' }),
        updateMany: async ({ where, data }: any) => {
          if (state !== where.status) return { count: 0 };
          state = data.status;
          return { count: 1 };
        },
      },
      auditLog: { create: async ({ data }: any) => { auditActions.push(data.action); return data; } },
    };
    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback(seniorTx);

    const nonCreatorPause = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'shared-session' }, body: { paused: true },
      user: { id: 'assigned-senior', role: 'SENIOR', fullName: 'Synthetic Senior' },
    } as any, nonCreatorPause as any);
    assert.equal(nonCreatorPause.statusCode, 200);
    assert.equal(state, 'PAUSED');
    assert.deepEqual(auditActions, ['ATTENDANCE_SESSION_PAUSED']);
    console.log('[PASS] A currently assigned Senior can pause a shared session created by another operator.');

    let claimAttempts = 0;
    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
      seniorAssignment: { findMany: async () => [{ cadetId: 'synthetic-assigned-cadet' }] },
      user: { findMany: async ({ where }: any) => where.id?.in ? [{ platoonName: 'Alpha' }] : [{ id: 'synthetic-assigned-cadet' }] },
      trainingSession: {
        findFirst: async () => ({ id: 'paused-session', status: 'PAUSED', targetPlatoon: 'Unit Contingent', title: 'Synthetic Fall-In' }),
        updateMany: async () => { claimAttempts += 1; return { count: 1 }; },
      },
      auditLog: { create: async () => undefined },
    });
    const pausedOpen = response();
    await startAttendanceScanner({
      params: { sessionId: 'paused-session' }, body: {},
      user: { id: 'assigned-senior', role: 'SENIOR', fullName: 'Synthetic Senior' },
    } as any, pausedOpen as any);
    assert.equal(pausedOpen.statusCode, 409);
    assert.equal(pausedOpen.body.code, 'SESSION_PAUSED');
    assert.equal(claimAttempts, 0);
    console.log('[PASS] Opening a PAUSED session does not reactivate it; only explicit resume can do so.');

    (prisma as any).trainingSession.findUnique = async () => ({
      id: 'shared-session', status: 'ACTIVE', conductedBy: 'different-creator', targetPlatoon: 'Unit Contingent',
      date: new Date('2026-12-01T00:00:00.000Z'),
    });
    (prisma as any).seniorAssignment.findMany = async () => [{ cadetId: 'synthetic-assigned-cadet' }];
    (prisma as any).user.findMany = async ({ where }: any) => where.id?.in
      ? [{ platoonName: 'Alpha' }]
      : [{ id: 'synthetic-assigned-cadet' }];
    (prisma as any).trainingSession.findFirst = async () => ({ id: 'shared-session' });
    (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
      trainingSession: { updateMany: async () => ({ count: 0 }) },
    });
    const nonCreatorEnd = response();
    await endAttendanceSession({
      params: { sessionId: 'shared-session' }, body: {},
      user: { id: 'assigned-senior', role: 'SENIOR', fullName: 'Synthetic Senior' },
    } as any, nonCreatorEnd as any);
    assert.equal(nonCreatorEnd.statusCode, 409, 'authorization should pass and reach the atomic state claim, not fail creator-only check');
    assert.equal(nonCreatorEnd.body.code, 'SESSION_NOT_ACTIVE');
    console.log('[PASS] A currently assigned non-creator Senior reaches the atomic close check; current assignment, not ownership, controls access.');
  } finally {
    (prisma as any).$transaction = original.transaction;
    (prisma.trainingSession as any).findUnique = original.sessionFindUnique;
    (prisma.trainingSession as any).findFirst = original.sessionFindFirst;
    (prisma.trainingSession as any).updateMany = original.sessionUpdateMany;
    (prisma.seniorAssignment as any).findMany = original.seniorAssignments;
    (prisma.user as any).findMany = original.userFindMany;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
