import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { setAttendanceSessionPaused } from '../controllers/attendance.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const originalTransaction = prisma.$transaction;
  let state = 'ACTIVE';
  const auditActions: string[] = [];
  (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
    trainingSession: {
      findUnique: async () => ({ id: 'synthetic-session', status: state, conductedBy: 'synthetic-admin', targetPlatoon: 'Synthetic Alpha' }),
      updateMany: async ({ where, data }: any) => {
        if (state !== where.status) return { count: 0 };
        state = data.status;
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: any) => { auditActions.push(data.action); return data; } },
  });

  try {
    const paused = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'synthetic-session' }, body: { paused: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, paused as any);
    assert.equal(paused.statusCode, 200);
    assert.equal(state, 'PAUSED');
    assert.deepEqual(auditActions, ['ATTENDANCE_SESSION_PAUSED']);

    const resumed = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'synthetic-session' }, body: { paused: false },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, resumed as any);
    assert.equal(resumed.statusCode, 200);
    assert.equal(state, 'ACTIVE');
    assert.deepEqual(auditActions, ['ATTENDANCE_SESSION_PAUSED', 'ATTENDANCE_SESSION_RESUMED']);

    const conflict = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'synthetic-session' }, body: { paused: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, conflict as any);
    assert.equal(conflict.statusCode, 200);
    const duplicatePause = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'synthetic-session' }, body: { paused: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, duplicatePause as any);
    assert.equal(duplicatePause.statusCode, 409);

    const denied = response();
    await setAttendanceSessionPaused({
      params: { sessionId: 'synthetic-session' }, body: { paused: false },
      user: { id: 'synthetic-cadet', role: 'CADET', fullName: 'Synthetic Cadet' },
    } as any, denied as any);
    assert.equal(denied.statusCode, 403);
    console.log('[PASS] Attendance session pause/resume uses conditional transitions and emits audit events.');
  } finally {
    (prisma as any).$transaction = originalTransaction;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
