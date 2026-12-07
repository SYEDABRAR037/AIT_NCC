import './test-isolation-guard';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import attendanceRoutes from '../routes/attendance.routes';
import biometricRoutes from '../routes/biometric.routes';
import { createMockBiometricProviderForTestHarness } from '../biometrics/mockProvider';
import {
  computeSessionAttendanceReport,
  formatScannerLeaseConflict,
  isOperatorLockHeldByOther,
  mayReleaseScannerLease,
  resolveCadetWingCategory,
} from '../services/attendanceSessionControl.service';
import {
  BiometricVerificationPersistence,
  executeServerSideFaceVerification,
  VerificationCandidate,
} from '../services/biometricAttendanceVerification.service';
import {
  BIOMETRIC_CONSENT_POLICY_HASH,
  BIOMETRIC_CONSENT_POLICY_VERSION,
} from '../controllers/biometricConsent.controller';
import {
  BiometricConsentGrant,
  BiometricTemplatePolicyRecord,
} from '../services/biometricConsentPolicy.service';

// Configure strict isolated mock harness env (local test only)
process.env.JWT_SECRET = 'synthetic-jwt-secret-for-face-attendance-workflow';
process.env.NCC_BIOMETRIC_TEST_HARNESS = 'true';
process.env.BIOMETRIC_PROVIDER = 'mock';
process.env.BIOMETRIC_MOCK_PROVIDER_ENABLED = 'true';
process.env.BIOMETRIC_SYNTHETIC_ID_ALLOWLIST = 'synthetic:cadet-a,synthetic:cadet-b';

const mockProvider = createMockBiometricProviderForTestHarness();

function tokenFor(userId: string, role: string): string {
  return jwt.sign({ userId, role, sid: `sid-${userId}` }, process.env.JWT_SECRET!, { expiresIn: '1h' });
}

async function runTests(): Promise<void> {
  // 1. Report math, Platoon-wise breakdown, strict His-SWS / Her-SWS / Unassigned calculations, and absent count
  {
    const reportingRoster = [
      { id: 'c1', fullName: 'Cadet Aarav', regimentalNumber: 'MH25SD001', platoonName: 'Senior Division', wingCategory: null },
      { id: 'c2', fullName: 'Cadet Bhavna', regimentalNumber: 'MH25SW001', platoonName: 'Senior Wing', wingCategory: 'HIS_SWS' },
      { id: 'c3', fullName: 'Cadet Chirag', regimentalNumber: 'MH25SD002', platoonName: 'Senior Division', wingCategory: 'HIS_SWS' },
      { id: 'c4', fullName: 'Cadet Divya', regimentalNumber: 'MH25SW002', platoonName: 'Senior Wing', wingCategory: 'HER_SWS' },
    ];
    const records = [
      { cadetId: 'c1', status: 'PRESENT', verificationMethod: 'BIOMETRIC_PROVIDER', createdAt: new Date('2026-12-01T01:00:00Z') },
      { cadetId: 'c2', status: 'MANUAL_PRESENT', verificationMethod: 'MANUAL_OVERRIDE', createdAt: new Date('2026-12-01T01:05:00Z') },
      { cadetId: 'c3', status: 'EXCUSED', verificationMethod: 'APPROVED_LEAVE', createdAt: new Date('2026-12-01T01:10:00Z') },
      { cadetId: 'c4', status: 'ABSENT', verificationMethod: 'NO_ATTENDANCE', createdAt: new Date('2026-12-01T01:15:00Z') },
    ];
    const report = computeSessionAttendanceReport({ reportingRoster, attendanceRecords: records, isClosed: true });
    assert.equal(report.totals.totalRoster, 4);
    assert.equal(report.totals.totalEligible, 3);
    assert.equal(report.totals.totalPresent, 2);
    assert.equal(report.totals.manualPresent, 1);
    assert.equal(report.totals.totalExcused, 1);
    assert.equal(report.totals.totalAbsent, 1);
    assert.equal(report.totals.attendancePercentage, 66.67);
    assert.equal(report.hisSws.totalRoster, 2);
    assert.equal(report.hisSws.total, 1);
    assert.equal(report.hisSws.present, 1);
    assert.equal(report.hisSws.excused, 1);
    assert.equal(report.herSws.total, 1);
    assert.equal(report.herSws.present, 0);
    assert.equal(report.herSws.absent, 1);
    assert.equal(report.unassigned.total, 1);
    assert.equal(report.unassigned.present, 1);
    assert.equal(report.platoonBreakdown.length, 2);
    assert.equal(resolveCadetWingCategory({ wingCategory: null }), 'UNASSIGNED');
    assert.equal(resolveCadetWingCategory({ wingCategory: 'HIS_SWS' }), 'HIS_SWS');
    assert.equal(resolveCadetWingCategory({ wingCategory: 'HER_SWS' }), 'HER_SWS');
    console.log('[PASS] Test 1: Platoon-wise, strict wingCategory (His-SWS, Her-SWS, Unassigned), excused, absent, and percentage calculations');
  }

  // 2. Single-operator concurrency lock check
  {
    const future = new Date(Date.now() + 60_000);
    const past = new Date(Date.now() - 1_000);
    assert.equal(isOperatorLockHeldByOther({ activeOperatorId: 'op-1', operatorLockExpiresAt: future, callerUserId: 'op-2' }), true);
    assert.equal(isOperatorLockHeldByOther({ activeOperatorId: 'op-1', operatorLockExpiresAt: future, callerUserId: 'op-1' }), false);
    assert.equal(isOperatorLockHeldByOther({ activeOperatorId: 'op-1', operatorLockExpiresAt: past, callerUserId: 'op-2' }), false);
    assert.equal(mayReleaseScannerLease('PLATOON_SENIOR', 'owner', 'owner'), true);
    assert.equal(mayReleaseScannerLease('PLATOON_SENIOR', 'other', 'owner'), false);
    assert.equal(mayReleaseScannerLease('ADMIN_ANO', 'admin', 'owner'), true);
    assert.equal(mayReleaseScannerLease('DRILL_INSTRUCTOR', 'di', 'owner'), false);
    const lockExpiry = new Date(Date.now() + 60_000);
    assert.equal(formatScannerLeaseConflict({ fullName: 'Synthetic Senior', role: 'SENIOR' }, lockExpiry), `Scanner is held by Synthetic Senior (SENIOR); lease expires ${lockExpiry.toISOString()}.`);
    assert.match(formatScannerLeaseConflict({ fullName: 'Synthetic Senior', role: 'SENIOR' }, past), /lease expired /);
    console.log('[PASS] Test 2: Single-operator concurrency lock enforcement and expiry');
  }

  // 3. Server-side verification pipeline using deterministic synthetic fixtures
  {
    const sessionState = { id: 'sess-1', status: 'ACTIVE', activeOperatorId: 'op-1', operatorLockExpiresAt: new Date(Date.now() + 60_000) };
    const recordedMarks = new Set<string>();
    const attempts: any[] = [];

    const persistence: BiometricVerificationPersistence = {
      async recordAttempt(input) {
        const id = `attempt-${attempts.length + 1}`;
        attempts.push({ id, ...input });
        return { id };
      },
      async markPresentUnique(input) {
        const key = `${input.sessionId}:${input.cadetId}`;
        if (recordedMarks.has(key)) return { duplicate: true };
        recordedMarks.add(key);
        return { duplicate: false, recordId: `rec-${recordedMarks.size}` };
      },
    };

    const grantA: BiometricConsentGrant = {
      grantId: 'grant-a',
      subjectCadetId: 'synthetic:cadet-a',
      purpose: 'ATTENDANCE_1_TO_1',
      providerType: 'SUBJECT',
      policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION,
      policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
      consentedAt: new Date('2026-12-01T00:00:00Z'),
    };
    const templateA: BiometricTemplatePolicyRecord = {
      templateId: 'tpl-a',
      cadetId: 'synthetic:cadet-a',
      lifecycleState: 'ACTIVE',
      consentGrantId: 'grant-a',
    };
    const revokedGrantB: BiometricConsentGrant = {
      grantId: 'grant-b',
      subjectCadetId: 'synthetic:cadet-b',
      purpose: 'ATTENDANCE_1_TO_1',
      providerType: 'SUBJECT',
      policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION,
      policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
      consentedAt: new Date('2026-12-01T00:00:00Z'),
      revokedAt: new Date('2026-12-01T00:05:00Z'),
      revokedByUserId: 'synthetic:cadet-b',
    };
    const templateB: BiometricTemplatePolicyRecord = {
      templateId: 'tpl-b',
      cadetId: 'synthetic:cadet-b',
      lifecycleState: 'ACTIVE',
      consentGrantId: 'grant-b',
    };

    const candidates: VerificationCandidate[] = [
      {
        cadetId: 'synthetic:cadet-a',
        fullName: 'Synthetic Cadet A',
        regimentalNumber: 'SYNTH-A-01',
        platoonName: 'Senior Division',
        referenceSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
        templatePolicy: templateA,
        consentGrant: grantA,
      },
      {
        cadetId: 'synthetic:cadet-b',
        fullName: 'Synthetic Cadet B (Revoked)',
        regimentalNumber: 'SYNTH-B-01',
        platoonName: 'Senior Wing',
        referenceSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-b', fixtureId: 'fixture-cadet-b-frontal' },
        templatePolicy: templateB,
        consentGrant: revokedGrantB,
      },
    ];

    // 3a. Fail-closed when provider not cleared and simulation off
    const blockedRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: false,
      approvedModelIdentifiers: new Set(),
      session: sessionState,
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-1',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
      candidates,
      persistence,
      allowSyntheticSimulation: false,
    });
    assert.equal(blockedRes.statusCode, 503);
    assert.equal(blockedRes.outcome, 'PROVIDER_UNAVAILABLE');

    // 3b. Paused session blocks scan
    const pausedRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: true,
      approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
      session: { ...sessionState, status: 'PAUSED' },
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-1',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
      candidates,
      persistence,
      allowSyntheticSimulation: true,
    });
    assert.equal(pausedRes.statusCode, 409);

    // 3c. Valid synthetic match marks present
    const okRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: true,
      approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
      session: sessionState,
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-1',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
      candidates,
      persistence,
      allowSyntheticSimulation: true,
    });
    assert.equal(okRes.statusCode, 201);
    assert.equal(okRes.outcome, 'VERIFIED_PRESENT');
    assert.equal(okRes.matchedCadet?.regimentalNumber, 'SYNTH-A-01');

    // 3c-ii. Mismatched alternate fixture returns UNKNOWN_FACE without marking
    const unknownAltRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: true,
      approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
      session: sessionState,
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-1b',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-alternate' },
      candidates,
      persistence,
      allowSyntheticSimulation: true,
    });
    assert.equal(unknownAltRes.statusCode, 404);
    assert.equal(unknownAltRes.outcome, 'UNKNOWN_FACE');

    // 3d. Concurrent / duplicate scan returns ALREADY_MARKED without duplicate record
    const dupResults = await Promise.all([
      executeServerSideFaceVerification({
        provider: mockProvider,
        providerCleared: true,
        approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
        session: sessionState,
        operator: { id: 'op-1', fullName: 'Senior One' },
        challengeId: 'ch-2',
        probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
        candidates,
        persistence,
        allowSyntheticSimulation: true,
      }),
      executeServerSideFaceVerification({
        provider: mockProvider,
        providerCleared: true,
        approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
        session: sessionState,
        operator: { id: 'op-1', fullName: 'Senior One' },
        challengeId: 'ch-3',
        probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-cadet-a-frontal' },
        candidates,
        persistence,
        allowSyntheticSimulation: true,
      }),
    ]);
    assert(dupResults.every((r) => r.outcome === 'ALREADY_MARKED' && r.statusCode === 200));
    assert.equal(recordedMarks.size, 1);

    // 3e. Revoked cadet template fails verification -> UNKNOWN_FACE
    const revokedRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: true,
      approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
      session: sessionState,
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-4',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-b', fixtureId: 'fixture-cadet-b-frontal' },
      candidates,
      persistence,
      allowSyntheticSimulation: true,
    });
    assert.equal(revokedRes.statusCode, 404);
    assert.equal(revokedRes.outcome, 'UNKNOWN_FACE');

    // 3f. Liveness / PAD failure rejected without marking
    const padFailRes = await executeServerSideFaceVerification({
      provider: mockProvider,
      providerCleared: true,
      approvedModelIdentifiers: new Set(['synthetic-fixture-set-v1']),
      session: sessionState,
      operator: { id: 'op-1', fullName: 'Senior One' },
      challengeId: 'ch-5',
      probeSample: { kind: 'SYNTHETIC_FIXTURE', subjectId: 'synthetic:cadet-a', fixtureId: 'fixture-pad-fail' },
      candidates,
      persistence,
      allowSyntheticSimulation: true,
    });
    assert.equal(padFailRes.statusCode, 403);
    assert.equal(padFailRes.outcome, 'LIVENESS_FAILED');
    console.log('[PASS] MOCK Test 3: Server verification, concurrency uniqueness, revocation block, and PAD liveness rejection');
  }

  // 4. Express HTTP integration tests (consent routes, RBAC, operator lock, corrections, report, hard-deny)
  {
    const users: Record<string, any> = {
      'senior-1': { id: 'senior-1', fullName: 'Senior 1', role: 'PLATOON_SENIOR', status: 'ACTIVE', platoonName: 'Senior Division' },
      'senior-2': { id: 'senior-2', fullName: 'Senior 2', role: 'PLATOON_SENIOR', status: 'ACTIVE', platoonName: 'Senior Division' },
      'senior-unit-1': { id: 'senior-unit-1', fullName: 'Senior Unit 1', role: 'SENIOR', status: 'ACTIVE', platoonName: 'Senior Division' },
      'ano-1': { id: 'ano-1', fullName: 'ANO One', role: 'ADMIN_ANO', status: 'ACTIVE', platoonName: null },
      'di-1': { id: 'di-1', fullName: 'Drill Instructor One', role: 'DRILL_INSTRUCTOR', status: 'ACTIVE', platoonName: null },
      'cadet-1': { id: 'cadet-1', fullName: 'Cadet 1', role: 'CADET', status: 'ACTIVE', platoonName: 'Senior Division', regimentalNumber: 'MH25SD101', collegeRollNumber: 'R101', wingCategory: 'HIS_SWS' },
      'cadet-2': { id: 'cadet-2', fullName: 'Cadet 2', role: 'CADET', status: 'ACTIVE', platoonName: 'Senior Wing', regimentalNumber: 'MH25SW102', collegeRollNumber: 'R102', wingCategory: 'HER_SWS' },
    };

    const consentRows: any[] = [];
    const enrollmentRows: Record<string, any> = {};
    const correctionRows: any[] = [];
    const attendanceRows: any[] = [];
    const auditLogs: any[] = [];
    const sessionRow: any = {
      id: 'sess-http-1',
      title: 'Parade Drill',
      activity: 'Foot Drill',
      timing: '0600 - 0730',
      startTime: '06:00',
      endTime: null,
      location: 'Parade Ground',
      notes: null,
      conductedBy: 'senior-1',
      creatorRole: 'PLATOON_SENIOR',
      targetPlatoon: 'Senior Division',
      status: 'ACTIVE',
      pausedAt: null,
      activeOperatorId: null,
      operatorLeaseToken: null,
      operatorLockedAt: null,
      operatorLockExpiresAt: null,
      expectedCount: 1,
      presentCount: 0,
      absentCount: 0,
      date: new Date('2026-12-01T00:00:00Z'),
    };

    const originals = {
      authFindFirst: prisma.authSession.findFirst,
      userFindUnique: prisma.user.findUnique,
      userFindFirst: prisma.user.findFirst,
      userFindMany: prisma.user.findMany,
      platoonAssignFindMany: prisma.platoonSeniorAssignment.findMany,
      drillAssignFindMany: prisma.drillInstructorAssignment.findMany,
      seniorAssignFindMany: prisma.seniorAssignment.findMany,
      leaveFindFirst: prisma.leave.findFirst,
      leaveFindMany: prisma.leave.findMany,
      trainingSessionFindFirst: prisma.trainingSession.findFirst,
      trainingSessionFindMany: prisma.trainingSession.findMany,
      trainingSessionCreate: prisma.trainingSession.create,
      trainingSessionFindUnique: prisma.trainingSession.findUnique,
      trainingSessionUpdateMany: prisma.trainingSession.updateMany,
      trainingSessionUpdate: prisma.trainingSession.update,
      trainingAttendanceFindMany: prisma.trainingAttendance.findMany,
      trainingAttendanceFindUnique: prisma.trainingAttendance.findUnique,
      trainingAttendanceUpsert: prisma.trainingAttendance.upsert,
      trainingAttendanceCount: prisma.trainingAttendance.count,
      correctionFindMany: prisma.attendanceCorrectionLog.findMany,
      correctionCreate: prisma.attendanceCorrectionLog.create,
      consentFindFirst: prisma.biometricConsent.findFirst,
      consentCreate: prisma.biometricConsent.create,
      consentUpdateMany: prisma.biometricConsent.updateMany,
      enrollFindUnique: prisma.biometricEnrollment.findUnique,
      enrollUpsert: prisma.biometricEnrollment.upsert,
      enrollUpdate: prisma.biometricEnrollment.update,
      templateDeleteMany: prisma.biometricTemplate.deleteMany,
      auditCreate: prisma.auditLog.create,
      tx: prisma.$transaction,
    };

    (prisma.authSession.findFirst as any) = async ({ where }: any) => ({
      id: where.id, userId: where.userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    });
    (prisma.user.findUnique as any) = async ({ where }: any) => users[where.id] || null;
    (prisma.user.findFirst as any) = async ({ where }: any) => users[where.id] || null;
    (prisma.user.findMany as any) = async ({ select }: any = {}) => [select?.id && !select?.fullName ? { id: 'cadet-1' } : {
      ...users['cadet-1'], trainingAttendances: [],
    }];
    (prisma.platoonSeniorAssignment.findMany as any) = async () => [{ platoon: { name: 'Senior Division' } }];
    (prisma.drillInstructorAssignment.findMany as any) = async ({ where }: any = {}) => where?.drillInstructorId === 'di-1' ? [{ platoon: { name: 'Senior Division' } }] : [];
    (prisma.seniorAssignment.findMany as any) = async ({ where }: any) => where?.seniorId === 'senior-unit-1' ? [{ cadetId: 'cadet-1' }] : [];
    (prisma.leave.findFirst as any) = async () => null;
    (prisma.leave.findMany as any) = async () => [];
    (prisma.trainingSession.findFirst as any) = async ({ where }: any) => (where.id === sessionRow.id ? { ...sessionRow } : null);
    (prisma.trainingSession.findMany as any) = async () => [];
    (prisma.trainingSession.create as any) = async ({ data }: any) => Object.assign(sessionRow, data, { id: `manual-session-${data.creatorRole}` });
    (prisma.trainingSession.findUnique as any) = async ({ where }: any) => (where.id === sessionRow.id ? { ...sessionRow } : null);
    const matchesWhere = (row: any, where: any): boolean => {
      if (!where) return true;
      if (where.id !== undefined && row.id !== where.id) return false;
      if (where.activeOperatorId !== undefined && row.activeOperatorId !== where.activeOperatorId) return false;
      if (where.operatorLeaseToken !== undefined && row.operatorLeaseToken !== where.operatorLeaseToken) return false;
      if (Object.hasOwn(where, 'operatorLockExpiresAt') && where.operatorLockExpiresAt === null && row.operatorLockExpiresAt !== null) return false;
      if (where.status !== undefined) {
        if (typeof where.status === 'string' && row.status !== where.status) return false;
        if (typeof where.status === 'object' && where.status?.not !== undefined && row.status === where.status.not) return false;
        if (typeof where.status === 'object' && Array.isArray(where.status?.in) && !where.status.in.includes(row.status)) return false;
      }
      if (where.operatorLockExpiresAt?.lte !== undefined) {
        if (!row.operatorLockExpiresAt || !(row.operatorLockExpiresAt <= where.operatorLockExpiresAt.lte)) return false;
      }
      if (Array.isArray(where.OR) && !where.OR.some((clause: any) => matchesWhere(row, clause))) return false;
      return true;
    };
    (prisma.trainingSession.updateMany as any) = async ({ where, data }: any) => {
      if (!matchesWhere(sessionRow, where)) return { count: 0 };
      Object.assign(sessionRow, data);
      return { count: 1 };
    };
    (prisma.trainingSession.update as any) = async ({ data }: any) => Object.assign(sessionRow, data);
    (prisma.trainingAttendance.findMany as any) = async () => attendanceRows;
    (prisma.trainingAttendance.findUnique as any) = async ({ where }: any) =>
      attendanceRows.find((r) => r.cadetId === where.sessionId_cadetId.cadetId) || null;
    (prisma.trainingAttendance.upsert as any) = async ({ where, create, update }: any) => {
      const idx = attendanceRows.findIndex((r) => r.cadetId === where.sessionId_cadetId.cadetId);
      if (idx >= 0) {
        Object.assign(attendanceRows[idx], update, { updatedAt: new Date() });
        return attendanceRows[idx];
      }
      const created = { id: `att-${attendanceRows.length + 1}`, ...create, cadet: users[create.cadetId], createdAt: new Date(), updatedAt: new Date() };
      attendanceRows.push(created);
      return created;
    };
    (prisma.trainingAttendance.count as any) = async ({ where }: any) => {
      const allowed = where?.status?.in || [where?.status];
      return attendanceRows.filter((r) => allowed.includes(r.status)).length;
    };
    (prisma.attendanceCorrectionLog.findMany as any) = async () => correctionRows;
    (prisma.attendanceCorrectionLog.create as any) = async ({ data }: any) => {
      const row = { id: `corr-${correctionRows.length + 1}`, ...data, createdAt: new Date() };
      correctionRows.push(row);
      return row;
    };
    (prisma.biometricConsent.findFirst as any) = async ({ where }: any) => {
      const matches = consentRows.filter((c) => c.subjectCadetId === where.subjectCadetId && (where.revokedAt === undefined || c.revokedAt === where.revokedAt));
      return matches[matches.length - 1] || null;
    };
    (prisma.biometricConsent.create as any) = async ({ data }: any) => {
      const row = { id: `consent-${consentRows.length + 1}`, ...data, consentedAt: new Date(), revokedAt: null };
      consentRows.push(row);
      return row;
    };
    (prisma.biometricConsent.updateMany as any) = async ({ where, data }: any) => {
      let count = 0;
      for (const c of consentRows) {
        if (c.subjectCadetId === where.subjectCadetId && c.revokedAt === null) {
          Object.assign(c, data);
          count++;
        }
      }
      return { count };
    };
    (prisma.biometricEnrollment.findUnique as any) = async ({ where }: any) => enrollmentRows[where.cadetId] || null;
    (prisma.biometricEnrollment.upsert as any) = async ({ where, create, update }: any) => {
      const prev = enrollmentRows[where.cadetId];
      const next = prev ? { ...prev, ...update, updatedAt: new Date() } : { id: 'enr-1', ...create, createdAt: new Date(), updatedAt: new Date() };
      enrollmentRows[where.cadetId] = next;
      return next;
    };
    (prisma.biometricEnrollment.update as any) = async ({ where, data }: any) => {
      enrollmentRows[where.cadetId] = { ...enrollmentRows[where.cadetId], ...data, updatedAt: new Date() };
      return enrollmentRows[where.cadetId];
    };
    (prisma.biometricTemplate.deleteMany as any) = async () => ({ count: 0 });
    (prisma.auditLog.create as any) = async ({ data }: any) => {
      auditLogs.push(data);
      return data;
    };
    (prisma.$transaction as any) = async (cb: any) => cb(prisma);

    const app = express();
    app.use(express.json());
    app.use('/api/attendance', attendanceRoutes);
    app.use('/api/biometric', biometricRoutes);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const base = `http://127.0.0.1:${port}`;

      // 4a. Policy & Consent grant + staff/guardian rejection + withdrawal
      const policyRes = await fetch(`${base}/api/biometric/policy`, {
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}` },
      });
      assert.equal(policyRes.status, 200);
      const policyBody = await policyRes.json() as any;
      assert.equal(policyBody.providerCleared, false);

      const staffGrantRes = await fetch(`${base}/api/biometric/consent`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ subjectCadetId: 'cadet-1', policyVersion: policyBody.policyVersion, policyTextHash: policyBody.policyTextHash }),
      });
      assert.equal(staffGrantRes.status, 403);

      const guardianGrantRes = await fetch(`${base}/api/biometric/consent`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ providerType: 'GUARDIAN', policyVersion: policyBody.policyVersion, policyTextHash: policyBody.policyTextHash }),
      });
      assert.equal(guardianGrantRes.status, 403);

      const cadetGrantRes = await fetch(`${base}/api/biometric/consent`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ policyVersion: policyBody.policyVersion, policyTextHash: policyBody.policyTextHash }),
      });
      assert.equal(cadetGrantRes.status, 201);
      assert.equal(((await cadetGrantRes.json()) as any).enrollmentStatus, 'PENDING');

      // 4b. Gated enroll & verify endpoints MUST stay 503
      const enrollRes = await fetch(`${base}/api/biometric/enroll`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(enrollRes.status, 503);

      const verifyRes = await fetch(`${base}/api/attendance/sessions/sess-http-1/verify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(verifyRes.status, 503);

      // 4c. Withdrawal changes status to REVOKED
      const withdrawRes = await fetch(`${base}/api/biometric/enrollment`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Test withdrawal' }),
      });
      assert.equal(withdrawRes.status, 200);
      assert.equal(((await withdrawRes.json()) as any).enrollmentStatus, 'REVOKED');

      // 4d. Scanner start is restricted to the two current attendance operators.
      const cadetStartRes = await fetch(`${base}/api/attendance/sessions/sess-http-1/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('cadet-1', 'CADET')}`, 'content-type': 'application/json' },
      });
      assert.equal(cadetStartRes.status, 403);

      for (const denied of [
        ['ano-1', 'ADMIN_ANO'],
        ['di-1', 'DRILL_INSTRUCTOR'],
      ]) {
        const deniedStart = await fetch(`${base}/api/attendance/sessions/sess-http-1/start`, {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenFor(denied[0], denied[1])}`, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(deniedStart.status, 403, `${denied[1]} cannot start the scanner`);
      }

      const hostedEnv = Object.fromEntries(['NODE_ENV', 'BIOMETRICS_ENABLED', 'BIOMETRIC_LOCAL_VOLUNTEER_MODE', 'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT'].map((key) => [key, process.env[key]]));
      try {
        process.env.NODE_ENV = 'development';
        process.env.BIOMETRICS_ENABLED = 'true';
        process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE = 'true';
        for (const key of ['RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT']) delete process.env[key];

        // The empty frame payload is intentionally invalid: HTTP 400 proves the
        // local path passed both route RBAC and the development clearance gate.
        for (const operator of [
          ['senior-unit-1', 'SENIOR'],
          ['senior-1', 'PLATOON_SENIOR'],
        ]) {
          const localScan = await fetch(`${base}/api/attendance/sessions/sess-http-1/scan`, {
            method: 'POST',
            headers: { authorization: `Bearer ${tokenFor(operator[0], operator[1])}` },
          });
          assert.equal(localScan.status, 400, `${operator[1]} passes RBAC and local clearance before frame validation`);
          const activeChallenge = await fetch(`${base}/api/attendance/sessions/sess-http-1/active-liveness/start`, {
            method: 'POST',
            headers: { authorization: `Bearer ${tokenFor(operator[0], operator[1])}` },
          });
          assert.equal(activeChallenge.status, 400, `${operator[1]} passes active-liveness RBAC before frame validation`);
        }

        for (const denied of [
          ['cadet-1', 'CADET'],
          ['di-1', 'DRILL_INSTRUCTOR'],
          ['ano-1', 'ADMIN_ANO'],
        ]) {
          const deniedScan = await fetch(`${base}/api/attendance/sessions/sess-http-1/scan`, {
            method: 'POST',
            headers: { authorization: `Bearer ${tokenFor(denied[0], denied[1])}` },
          });
          assert.equal(deniedScan.status, 403, `${denied[1]} is rejected before local face processing`);
          const deniedChallenge = await fetch(`${base}/api/attendance/sessions/sess-http-1/active-liveness/start`, {
            method: 'POST',
            headers: { authorization: `Bearer ${tokenFor(denied[0], denied[1])}` },
          });
          assert.equal(deniedChallenge.status, 403, `${denied[1]} is rejected before active-liveness processing`);
        }

        process.env.NODE_ENV = 'production';
        const hostedScan = await fetch(`${base}/api/attendance/sessions/sess-http-1/scan`, {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}` },
        });
        assert.equal(hostedScan.status, 503, 'hosted biometric scanning remains denied even for an authorized operator');
        assert.equal(((await hostedScan.json()) as any).code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
      } finally {
        for (const [key, value] of Object.entries(hostedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }

      // Both authorized roles can acquire scanner access on the local/dev path.
      const seniorStart = await fetch(`${base}/api/attendance/sessions/sess-http-1/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-unit-1', 'SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(seniorStart.status, 200);
      sessionRow.activeOperatorId = null;
      sessionRow.operatorLeaseToken = null;
      sessionRow.operatorLockExpiresAt = null;

      const start1 = await fetch(`${base}/api/attendance/sessions/sess-http-1/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(start1.status, 200);

      const start2Conflict = await fetch(`${base}/api/attendance/sessions/sess-http-1/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-2', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(start2Conflict.status, 409);

      const pause1 = await fetch(`${base}/api/attendance/sessions/sess-http-1/pause`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(pause1.status, 200);

      const resume2 = await fetch(`${base}/api/attendance/sessions/sess-http-1/resume`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-2', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(resume2.status, 200);

      // 4e. Manual correction requires mandatory reason and writes correction log
      const badCorr = await fetch(`${base}/api/attendance/sessions/sess-http-1/correct`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ cadetId: 'cadet-1', status: 'MANUAL_PRESENT', reason: 'no' }),
      });
      assert.equal(badCorr.status, 400);

      const goodCorr = await fetch(`${base}/api/attendance/sessions/sess-http-1/correct`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ cadetId: 'cadet-1', status: 'MANUAL_PRESENT', reason: 'Present in parade verification' }),
      });
      assert.equal(goodCorr.status, 200);
      assert.equal(correctionRows.length, 1);

      const reportRes = await fetch(`${base}/api/attendance/sessions/sess-http-1/report`, {
        headers: { authorization: `Bearer ${tokenFor('senior-1', 'PLATOON_SENIOR')}` },
      });
      assert.equal(reportRes.status, 200);
      const reportBody = await reportRes.json() as any;
      assert.equal(reportBody.totals.totalPresent, 1);
      assert.equal(reportBody.hisSws.present, 1);
      assert.equal(reportBody.correctionLogs.length, 1);

      // All three manual operators must be able to create a session, read its
      // assigned roster, and record attendance. Only scanner endpoints have
      // the narrower SENIOR / PLATOON_SENIOR policy.
      for (const operator of [
        ['di-1', 'DRILL_INSTRUCTOR'],
        ['senior-unit-1', 'SENIOR'],
        ['senior-1', 'PLATOON_SENIOR'],
      ]) {
        attendanceRows.length = 0;
        const auth = { authorization: `Bearer ${tokenFor(operator[0], operator[1])}` };
        const eligibility = await fetch(`${base}/api/attendance/sessions/eligibility-preview`, {
          method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ activity: 'Manual role regression', date: '2026-12-01' }),
        });
        assert.equal(eligibility.status, 200, `${operator[1]} can preview eligible manual attendance`);

        const created = await fetch(`${base}/api/attendance/sessions`, {
          method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ activity: 'Manual role regression', date: '2026-12-01', location: 'Parade Ground' }),
        });
        assert.equal(created.status, 201, `${operator[1]} can create a manual session`);
        const createdBody = await created.json() as any;
        assert.equal(createdBody.session.status, 'ACTIVE');
        const manualSessionId = createdBody.session.id;

        const roster = await fetch(`${base}/api/attendance/sessions/${manualSessionId}/eligible-cadets`, { headers: auth });
        assert.equal(roster.status, 200, `${operator[1]} can open the manual roster`);
        assert.equal(((await roster.json()) as any).cadets[0].id, 'cadet-1');

        const marked = await fetch(`${base}/api/attendance/sessions/${manualSessionId}/mark`, {
          method: 'PATCH', headers: { ...auth, 'content-type': 'application/json' },
          // EXCUSED proves the manual write path without exercising outbound
          // attendance notification delivery from this synthetic test.
          body: JSON.stringify({ cadetId: 'cadet-1', status: 'EXCUSED' }),
        });
        assert.equal(marked.status, 200, `${operator[1]} can manually mark attendance`);
        assert.equal(((await marked.json()) as any).record.verificationMethod, 'MANUAL_AUDITED');

        if (operator[1] === 'DRILL_INSTRUCTOR') {
          const scannerStart = await fetch(`${base}/api/attendance/sessions/${manualSessionId}/start`, {
            method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({}),
          });
          assert.equal(scannerStart.status, 403, 'Drill Instructor manual access does not grant scanner access');
        }
      }

      console.log('[PASS] MOCK Test 4: HTTP manual-session creation, roster and marking for DI/SENIOR/PLATOON_SENIOR; scanner remains restricted to SENIOR/PLATOON_SENIOR; local scan clearance, hosted hard-deny, consent lifecycle, operator lock, pause/resume, corrections & report');
    } finally {
      server.close();
      (prisma.authSession.findFirst as any) = originals.authFindFirst;
      (prisma.user.findUnique as any) = originals.userFindUnique;
      (prisma.user.findFirst as any) = originals.userFindFirst;
      (prisma.user.findMany as any) = originals.userFindMany;
      (prisma.platoonSeniorAssignment.findMany as any) = originals.platoonAssignFindMany;
      (prisma.drillInstructorAssignment.findMany as any) = originals.drillAssignFindMany;
      (prisma.seniorAssignment.findMany as any) = originals.seniorAssignFindMany;
      (prisma.leave.findFirst as any) = originals.leaveFindFirst;
      (prisma.leave.findMany as any) = originals.leaveFindMany;
      (prisma.trainingSession.findFirst as any) = originals.trainingSessionFindFirst;
      (prisma.trainingSession.findMany as any) = originals.trainingSessionFindMany;
      (prisma.trainingSession.create as any) = originals.trainingSessionCreate;
      (prisma.trainingSession.findUnique as any) = originals.trainingSessionFindUnique;
      (prisma.trainingSession.updateMany as any) = originals.trainingSessionUpdateMany;
      (prisma.trainingSession.update as any) = originals.trainingSessionUpdate;
      (prisma.trainingAttendance.findMany as any) = originals.trainingAttendanceFindMany;
      (prisma.trainingAttendance.findUnique as any) = originals.trainingAttendanceFindUnique;
      (prisma.trainingAttendance.upsert as any) = originals.trainingAttendanceUpsert;
      (prisma.trainingAttendance.count as any) = originals.trainingAttendanceCount;
      (prisma.attendanceCorrectionLog.findMany as any) = originals.correctionFindMany;
      (prisma.attendanceCorrectionLog.create as any) = originals.correctionCreate;
      (prisma.biometricConsent.findFirst as any) = originals.consentFindFirst;
      (prisma.biometricConsent.create as any) = originals.consentCreate;
      (prisma.biometricConsent.updateMany as any) = originals.consentUpdateMany;
      (prisma.biometricEnrollment.findUnique as any) = originals.enrollFindUnique;
      (prisma.biometricEnrollment.upsert as any) = originals.enrollUpsert;
      (prisma.biometricEnrollment.update as any) = originals.enrollUpdate;
      (prisma.biometricTemplate.deleteMany as any) = originals.templateDeleteMany;
      (prisma.auditLog.create as any) = originals.auditCreate;
      (prisma.$transaction as any) = originals.tx;
    }
  }
}

runTests().catch((err) => {
  console.error('face-attendance-workflow test failed:', err);
  process.exit(1);
});
