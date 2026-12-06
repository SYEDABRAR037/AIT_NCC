import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import * as notificationService from '../services/attendanceNotification.service';
import { markAttendance, toBiometricAttendanceConfirmation } from '../controllers/attendance.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const biometricConfirmation = toBiometricAttendanceConfirmation({
    id: 'synthetic-record', status: 'PRESENT', createdAt: new Date(0), confidenceScore: 0.99,
    verificationAttemptId: 'private-attempt', cadet: {
      id: 'synthetic-cadet', fullName: 'Synthetic Cadet', regimentalNumber: 'TEST-C01',
      phone: '+10000000000', email: 'cadet@test.invalid',
    },
  });
  assert.equal(biometricConfirmation.cadet.regimentalNumber, 'TEST-C01');
  assert.deepEqual(Object.keys(biometricConfirmation.cadet).sort(), ['fullName', 'id', 'regimentalNumber']);
  assert.equal(Object.hasOwn(biometricConfirmation, 'confidenceScore'), false);
  assert.equal(Object.hasOwn(biometricConfirmation, 'verificationAttemptId'), false);

  const originals = {
    env: process.env.NODE_ENV,
    sessionFindFirst: prisma.trainingSession.findFirst,
    sessionUpdateMany: prisma.trainingSession.updateMany,
    userFindFirst: prisma.user.findFirst,
    leaveFindFirst: prisma.leave.findFirst,
    attendanceFindUnique: prisma.trainingAttendance.findUnique,
    transaction: prisma.$transaction,
    notification: notificationService.triggerPresentAttendanceNotifications,
  };
  let writes = 0;
  let audit: any;
  let notificationCalls = 0;
  const syntheticCadet = {
    id: 'synthetic-test-cadet', fullName: 'Synthetic Test Cadet', regimentalNumber: 'TEST-C01',
    email: 'cadet@test.invalid', phone: null, platoonName: 'Alpha', role: 'CADET', status: 'ACTIVE',
  };
  const session = { id: 'synthetic-session', status: 'ACTIVE', title: 'Synthetic session', activity: 'Test', date: new Date(), targetPlatoon: 'Alpha', expectedCount: 1 };

  try {
    (prisma.trainingSession as any).findFirst = async () => session;
    (prisma.trainingSession as any).updateMany = async () => ({ count: 1 });
    (prisma.user as any).findFirst = async () => syntheticCadet;
    (prisma.leave as any).findFirst = async () => null;
    (prisma.trainingAttendance as any).findUnique = async () => null;
    (notificationService as any).triggerPresentAttendanceNotifications = async () => { notificationCalls += 1; };
    (prisma as any).$transaction = async (callback: any) => callback({
      trainingSession: {
        updateMany: async () => ({ count: 1 }),
        findFirst: async () => session,
      },
      user: { findFirst: async () => syntheticCadet },
      leave: { findFirst: async () => null },
      trainingAttendance: {
        findUnique: async () => null,
        upsert: async ({ create }: any) => {
          writes += 1;
          return { id: 'synthetic-attendance', ...create, cadet: {
            id: syntheticCadet.id, fullName: syntheticCadet.fullName,
            regimentalNumber: syntheticCadet.regimentalNumber,
          } };
        },
        count: async () => 1,
      },
      auditLog: { create: async ({ data }: any) => { audit = data; return { id: 'synthetic-audit' }; } },
    });

    process.env.NODE_ENV = 'production';
    const production = response();
    await markAttendance({
      params: { sessionId: session.id },
      body: { cadetId: syntheticCadet.id, status: 'PRESENT', simulationOnly: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, production as any);
    assert.equal(production.statusCode, 404);
    assert.equal(writes, 0);

    process.env.NODE_ENV = 'development';
    const success = response();
    await markAttendance({
      params: { sessionId: session.id },
      body: { cadetId: syntheticCadet.id, status: 'PRESENT', simulationOnly: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, success as any);
    assert.equal(success.statusCode, 200);
    assert.equal(success.body.simulationOnly, true);
    assert.equal(success.body.record.verificationMethod, 'SIMULATION_TEST');
    assert.equal(success.body.record.cadet.regimentalNumber, 'TEST-C01');
    assert.equal(Object.hasOwn(success.body.record.cadet, 'phone'), false, 'attendance response includes regimental number but no phone');
    assert.equal(audit.action, 'ATTENDANCE_SIMULATION_TEST_MARKED');
    assert.equal(JSON.parse(audit.details).method, 'SIMULATION_TEST');
    assert.equal(writes, 1);
    assert.equal(notificationCalls, 0);

    (prisma.user as any).findFirst = async () => ({ ...syntheticCadet, regimentalNumber: 'REAL-001', email: 'cadet@school.edu' });
    const realCadet = response();
    await markAttendance({
      params: { sessionId: session.id },
      body: { cadetId: syntheticCadet.id, status: 'PRESENT', simulationOnly: true },
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
    } as any, realCadet as any);
    assert.equal(realCadet.statusCode, 400);
    assert.equal(realCadet.body.code, 'SYNTHETIC_IDENTITY_REQUIRED');
    assert.equal(writes, 1, 'real identity is rejected without an attendance write');
    console.log('[PASS] Synthetic scanner attendance is development-only, synthetic-identity constrained, audited, and notification-free.');
  } finally {
    process.env.NODE_ENV = originals.env;
    (prisma.trainingSession as any).findFirst = originals.sessionFindFirst;
    (prisma.trainingSession as any).updateMany = originals.sessionUpdateMany;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.leave as any).findFirst = originals.leaveFindFirst;
    (prisma.trainingAttendance as any).findUnique = originals.attendanceFindUnique;
    (prisma as any).$transaction = originals.transaction;
    (notificationService as any).triggerPresentAttendanceNotifications = originals.notification;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
