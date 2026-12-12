import './test-isolation-guard';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import attendanceRoutes from '../routes/attendance.routes';

const originals = {
  transaction: prisma.$transaction,
  auditLogCreate: prisma.auditLog.create,
  authSessionFindFirst: prisma.authSession.findFirst,
  userFindUnique: prisma.user.findUnique,
  userFindMany: prisma.user.findMany,
  trainingSessionFindFirst: prisma.trainingSession.findFirst,
  trainingSessionFindMany: prisma.trainingSession.findMany,
  trainingSessionFindUnique: prisma.trainingSession.findUnique,
  trainingSessionCreate: prisma.trainingSession.create,
  trainingSessionUpdate: prisma.trainingSession.update,
  trainingAttendanceCount: prisma.trainingAttendance.count,
  trainingAttendanceFindMany: prisma.trainingAttendance.findMany,
  leaveFindMany: prisma.leave.findMany,
  attendanceNotificationFindMany: prisma.attendanceNotification.findMany,
  userCount: prisma.user.count,
  drillAssignmentsFindMany: prisma.drillInstructorAssignment.findMany,
  platoonSeniorAssignmentsFindMany: prisma.platoonSeniorAssignment.findMany,
  seniorAssignmentsFindMany: prisma.seniorAssignment.findMany,
};

const staffId = 'synthetic-staff';
const cadets = [
  { id: 'synthetic-cadet-alpha', fullName: 'Synthetic Alpha Cadet', regimentalNumber: 'TEST-A001', collegeRollNumber: 'TEST-ROLL-A001', platoonName: 'Alpha', status: 'ACTIVE', role: 'CADET', phone: null, trainingAttendances: [{ status: 'PRESENT' }] },
  { id: 'synthetic-cadet-bravo', fullName: 'Synthetic Bravo Cadet', regimentalNumber: 'TEST-B001', collegeRollNumber: 'TEST-ROLL-B001', platoonName: 'Bravo', status: 'APPROVED', role: 'CADET', phone: null, trainingAttendances: [] },
];
let staffRole = 'ADMIN_ANO';
let sessionStatusOverride: string | null = null;
let assignedPlatoons = ['Alpha'];
let seniorAssignedCadetIds = ['synthetic-cadet-alpha'];
let authSessionExists = true;
let lastCadetQuery: any;
let createdSessionData: any;
let trainingSessionUpdateCalls = 0;
const attendanceDate = new Date();
const sessions = [
  { id: 'synthetic-session-alpha', title: 'Synthetic Alpha Session', targetPlatoon: 'Alpha', conductedBy: 'another-officer', date: attendanceDate, status: 'ACTIVE', expectedCount: 1, presentCount: 1, attendanceCadetIds: ['synthetic-cadet-alpha'] },
  { id: 'synthetic-session-bravo', title: 'Synthetic Bravo Session', targetPlatoon: 'Bravo', conductedBy: 'another-officer', date: attendanceDate, status: 'ACTIVE', expectedCount: 1, presentCount: 1, attendanceCadetIds: ['synthetic-cadet-bravo'] },
  { id: 'synthetic-session-all-cadets', title: 'Synthetic All Cadets Session', targetPlatoon: 'All Cadets', conductedBy: 'another-officer', date: attendanceDate, status: 'ACTIVE', expectedCount: 1, presentCount: 0, attendanceCadetIds: [] },
  { id: 'synthetic-session-owned-by-staff', title: 'Synthetic Owned Session', targetPlatoon: 'Bravo', conductedBy: staffId, date: attendanceDate, status: 'CLOSED', expectedCount: 1, presentCount: 0, attendanceCadetIds: ['synthetic-cadet-bravo'] },
];
const notificationFixture = [
  { id: 'synthetic-notification-alpha', sessionId: 'synthetic-session-alpha', cadetId: 'synthetic-cadet-alpha', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000001', status: 'SENT', providerMessageId: null, failureReason: null, queuedAt: attendanceDate, sentAt: attendanceDate, deliveredAt: null, failedAt: null, cadet: cadets[0] },
  { id: 'synthetic-notification-bravo', sessionId: 'synthetic-session-bravo', cadetId: 'synthetic-cadet-bravo', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000002', status: 'SENT', providerMessageId: null, failureReason: null, queuedAt: attendanceDate, sentAt: attendanceDate, deliveredAt: null, failedAt: null, cadet: cadets[1] },
];

const staff = {
  id: staffId, fullName: 'Synthetic Staff', regimentalNumber: 'TEST-STAFF',
  collegeRollNumber: 'TEST-STAFF-ROLL', email: 'staff@example.test', role: staffRole,
  status: 'ACTIVE', platoonName: 'Alpha', profilePhotoUrl: null,
};

const sessionMatchesScope = (session: typeof sessions[number], where: any): boolean => {
  if (where.id !== session.id) return false;
  if (where.targetPlatoon?.in) return where.targetPlatoon.in.includes(session.targetPlatoon);
  if (!where.OR) return true;
  return where.OR.some((condition: any) => {
    if (condition.conductedBy) return condition.conductedBy === session.conductedBy;
    if (condition.targetPlatoon?.in) return condition.targetPlatoon.in.includes(session.targetPlatoon);
    const allowedIds = condition.attendance?.some?.cadetId?.in;
    if (allowedIds) return session.attendanceCadetIds.some((id) => allowedIds.includes(id));
    return false;
  });
};

async function run() {
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'synthetic-jwt-secret-for-isolated-route-contract-tests';
  (prisma.authSession.findFirst as any) = async () => authSessionExists ? ({
    id: 'synthetic-auth-session', userId: staffId,
    expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
  }) : null;
  (prisma.user.findUnique as any) = async ({ where, select }: any) => {
    if (where.id === staffId) return { ...staff, role: staffRole };
    if (select?.platoonName && !select?.fullName) {
      const requestedIds = Array.isArray(where.id?.in) ? where.id.in : (typeof where.id === 'string' ? [where.id] : []);
      return cadets.filter((cadet) => requestedIds.includes(cadet.id)).map(({ platoonName }) => ({ platoonName }));
    }
    return null;
  };
  (prisma.user.findMany as any) = async (args: any) => {
    if (args?.select?.id && !args?.select?.fullName && !args?.select?.platoonName) {
      const authorizedPlatoons: string[] = args.where.platoonName?.in || [];
      return cadets.filter((cadet) => cadet.role === args.where.role && authorizedPlatoons.includes(cadet.platoonName)).map(({ id }) => ({ id }));
    }
    if (args?.select?.platoonName && !args?.select?.fullName) {
      const ids: string[] = args.where.id?.in || [];
      return cadets.filter((cadet) => ids.includes(cadet.id)).map(({ platoonName }) => ({ platoonName }));
    }
    lastCadetQuery = args;
    let result = cadets.filter((cadet) => cadet.role === args.where.role && args.where.status.in.includes(cadet.status));
    if (args.where.platoonName) result = result.filter((cadet) => cadet.platoonName === args.where.platoonName);
    if (args.where.id?.in) result = result.filter((cadet) => args.where.id.in.includes(cadet.id));
    return result.map((cadet) => Object.fromEntries(Object.entries(args.select)
      .map(([field, selected]) => [field, field === 'trainingAttendances'
        ? cadet.trainingAttendances
        : (selected ? (cadet as any)[field] : undefined)])));
  };
  (prisma.trainingSession.findFirst as any) = async (args: any) => {
    const session = sessions.find((candidate) => sessionMatchesScope(candidate, args.where));
    if (!session) return null;
    const status = sessionStatusOverride || session.status;
    return {
      id: session.id, targetPlatoon: session.targetPlatoon, date: session.date, status,
      expectedCount: session.expectedCount, presentCount: session.presentCount,
      ...(args.include ? {
        attendance: session.attendanceCadetIds.map((cadetId) => ({
          cadetId,
          status: 'PRESENT',
          cadet: cadets.find((cadet) => cadet.id === cadetId),
        })),
      } : {}),
    };
  };
  (prisma.trainingSession.findUnique as any) = async () => null;
  (prisma.trainingSession.findMany as any) = async () => [];
  (prisma.trainingSession.create as any) = async ({ data }: any) => {
    createdSessionData = data;
    return { id: 'synthetic-created-session', ...data };
  };
  (prisma as any).$transaction = async (callback: (tx: any) => Promise<unknown>) => callback({
    trainingSession: { create: prisma.trainingSession.create },
    auditLog: { create: async ({ data }: any) => data },
  });
  (prisma.trainingSession.update as any) = async ({ where, data }: any) => {
    trainingSessionUpdateCalls++;
    return { id: where.id, ...data };
  };
  (prisma.trainingAttendance.count as any) = async ({ where }: any) => sessions
    .find((session) => session.id === where.sessionId)?.attendanceCadetIds
    .filter((cadetId) => (!where.cadetId?.in || where.cadetId.in.includes(cadetId)) && where.status === 'PRESENT').length || 0;
  (prisma.trainingAttendance.findMany as any) = async ({ where }: any) => sessions
    .find((candidate) => candidate.id === where.sessionId)?.attendanceCadetIds
    .filter((cadetId) => !where.cadetId?.in || where.cadetId.in.includes(cadetId))
    .map((cadetId) => ({ cadetId, status: 'PRESENT' })) || [];
  (prisma.leave.findMany as any) = async () => [];
  (prisma.attendanceNotification.findMany as any) = async ({ where }: any) => notificationFixture.filter((item) => item.sessionId === where.sessionId);
  (prisma.user.count as any) = async () => cadets.length;
  (prisma.drillInstructorAssignment.findMany as any) = async () => assignedPlatoons.map((name) => ({ platoon: { name } }));
  (prisma.platoonSeniorAssignment.findMany as any) = async () => [{ platoon: { name: 'Alpha' } }];
  (prisma.seniorAssignment.findMany as any) = async () => seniorAssignedCadetIds.map((cadetId) => ({ cadetId }));

  const app = express();
  app.use(express.json());
  app.use('/api/attendance', attendanceRoutes);
  const server = await new Promise<any>((resolveListen, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolveListen(listening));
    listening.once('error', reject);
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}/api/attendance`;
  const tokenForRole = (role = staffRole) => {
    staffRole = role;
    return jwt.sign({ userId: staffId, sid: 'synthetic-auth-session' }, process.env.JWT_SECRET!, { expiresIn: '2m' });
  };
  const rosterRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/eligible-cadets`, {
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });
  const eligibilityPreviewRequest = (role: string, body: Record<string, unknown>) => fetch(`${base}/sessions/eligibility-preview`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenForRole(role)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const sessionCreationRequest = (role: string, body: Record<string, unknown>) => fetch(`${base}/sessions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenForRole(role)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const sessionDetailRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}`, {
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });
  const liveStatsRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/live-stats`, {
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });
  const absentListRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/absent-list`, {
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });
  const notificationsRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/notifications`, {
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });
  const markRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/mark`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${tokenForRole(role)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ cadetId: 'synthetic-cadet-alpha', status: 'PRESENT' }),
  });
  const bulkImportRequest = (sessionId: string, role = staffRole) => fetch(`${base}/bulk-import`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenForRole(role)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, records: [{ identifier: 'TEST-A001', status: 'PRESENT' }] }),
  });
  const endSessionRequest = (sessionId: string, role = staffRole) => fetch(`${base}/sessions/${sessionId}/end`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenForRole(role)}` },
  });

  try {
    const unauthorized = await fetch(`${base}/sessions/synthetic-session-alpha/eligible-cadets`);
    assert.equal(unauthorized.status, 401, 'missing authentication must be denied');

    const wrongRole = await rosterRequest('synthetic-session-alpha', 'CADET');
    assert.equal(wrongRole.status, 403, 'cadets cannot access the staff roster endpoint');

    authSessionExists = false;
    const revokedSession = await rosterRequest('synthetic-session-alpha', 'ADMIN_ANO');
    assert.equal(revokedSession.status, 401, 'revoked or missing authentication sessions are denied');
    authSessionExists = true;

    // The same role-specific visibility predicate is used by the session list and detail endpoint.
    const authorizedPlatoonSession = await rosterRequest('synthetic-session-alpha', 'PLATOON_SENIOR');
    assert.equal(authorizedPlatoonSession.status, 200, 'Platoon Seniors can access sessions targeting their assigned platoon');
    const unrelatedPlatoonSession = await rosterRequest('synthetic-session-bravo', 'PLATOON_SENIOR');
    assert.equal(unrelatedPlatoonSession.status, 404, 'unrelated Platoon Senior session IDs are concealed');
    const unrelatedPlatoonBody = await unrelatedPlatoonSession.json() as any;
    assert.deepEqual(unrelatedPlatoonBody, { success: false, message: 'Attendance session not found.' });
    const nonexistentSession = await rosterRequest('synthetic-session-does-not-exist', 'PLATOON_SENIOR');
    assert.equal(nonexistentSession.status, 404);
    assert.deepEqual(await nonexistentSession.json(), unrelatedPlatoonBody, 'unrelated and nonexistent session IDs have the same non-disclosing response');

    const authorizedSeniorSession = await rosterRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(authorizedSeniorSession.status, 200, 'Seniors can access sessions targeting their assigned cadets\' platoon');
    seniorAssignedCadetIds = ['synthetic-cadet-bravo'];
    const unrelatedSeniorSession = await rosterRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(unrelatedSeniorSession.status, 404, 'unrelated Senior session IDs are concealed');
    seniorAssignedCadetIds = ['synthetic-cadet-alpha'];

    // "All Cadets" means all cadets within the authenticated operator's scope.
    // It must not turn a session target into a browser-controlled scope bypass.
    const seniorAllCadetsRoster = await rosterRequest('synthetic-session-all-cadets', 'SENIOR');
    assert.equal(seniorAllCadetsRoster.status, 200);
    assert.deepEqual((await seniorAllCadetsRoster.json() as any).cadets.map((cadet: any) => cadet.id), ['synthetic-cadet-alpha']);
    const platoonSeniorAllCadetsRoster = await rosterRequest('synthetic-session-all-cadets', 'PLATOON_SENIOR');
    assert.equal(platoonSeniorAllCadetsRoster.status, 200);
    assert.deepEqual((await platoonSeniorAllCadetsRoster.json() as any).cadets.map((cadet: any) => cadet.id), ['synthetic-cadet-alpha']);

    assignedPlatoons = ['Bravo'];
    const unrelatedDrillSession = await rosterRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(unrelatedDrillSession.status, 404, 'unauthorized Drill Instructor session IDs are concealed');
    assignedPlatoons = ['Alpha'];

    const adminSession = await rosterRequest('synthetic-session-bravo', 'ADMIN_ANO');
    assert.equal(adminSession.status, 200, 'administrator visibility remains unrestricted as in the session list');

    // Eligibility preview/create count contract: active and approved synthetic
    // cadets are included, individual platoon targets narrow the same scope,
    // and Platoon Senior options come only from server-derived assignments.
    seniorAssignedCadetIds = ['synthetic-cadet-alpha', 'synthetic-cadet-bravo'];
    const seniorAllPreview = await eligibilityPreviewRequest('SENIOR', {
      activity: 'Synthetic All Cadets Muster', date: '2026-11-29', targetPlatoon: 'All Cadets',
    });
    const seniorAllPreviewBody = await seniorAllPreview.json() as any;
    assert.equal(seniorAllPreview.status, 200);
    assert.equal(seniorAllPreviewBody.expectedCount, 2, 'All Cadets includes authorized ACTIVE and APPROVED synthetic cadets');
    const seniorPlatoonPreview = await eligibilityPreviewRequest('SENIOR', {
      activity: 'Synthetic Alpha Muster', date: '2026-11-29', targetPlatoon: 'Alpha',
    });
    assert.equal((await seniorPlatoonPreview.json() as any).expectedCount, 1, 'an individual platoon target narrows the roster');
    const seniorCreatedSession = await sessionCreationRequest('SENIOR', {
      activity: 'Synthetic Senior Muster', date: '2026-11-29', targetPlatoon: 'All Cadets',
    });
    const seniorCreatedSessionBody = await seniorCreatedSession.json() as any;
    assert.equal(seniorCreatedSession.status, 201);
    assert.equal(seniorCreatedSessionBody.expectedCount, 2);
    assert.equal(seniorCreatedSessionBody.session.status, 'ACTIVE');

    const platoonPreview = await eligibilityPreviewRequest('PLATOON_SENIOR', {
      activity: 'Synthetic Assigned Platoon Muster', date: '2026-11-29',
    });
    const platoonPreviewBody = await platoonPreview.json() as any;
    assert.equal(platoonPreview.status, 200);
    assert.equal(platoonPreviewBody.targetPlatoon, 'Alpha');
    assert.deepEqual(platoonPreviewBody.authorizedTargetPlatoons, ['Alpha']);
    assert.equal(platoonPreviewBody.expectedCount, 1);
    const platoonCreatedSession = await sessionCreationRequest('PLATOON_SENIOR', {
      activity: 'Synthetic Platoon Muster', date: '2026-11-29', targetPlatoon: 'Alpha',
    });
    const platoonCreatedSessionBody = await platoonCreatedSession.json() as any;
    assert.equal(platoonCreatedSession.status, 201);
    assert.equal(platoonCreatedSessionBody.expectedCount, 1);
    assert.equal(platoonCreatedSessionBody.session.targetPlatoon, 'Alpha');
    const unauthorizedPlatoonPreview = await eligibilityPreviewRequest('PLATOON_SENIOR', {
      activity: 'Synthetic Out-of-Scope Muster', date: '2026-11-29', targetPlatoon: 'All Cadets',
    });
    assert.equal(unauthorizedPlatoonPreview.status, 403, 'the server continues to reject a target outside the assigned platoon scope');

    seniorAssignedCadetIds = [];
    const emptyScopedPreview = await eligibilityPreviewRequest('SENIOR', {
      activity: 'Synthetic Empty Scope Muster', date: '2026-11-29', targetPlatoon: 'All Cadets',
    });
    const emptyScopedPreviewBody = await emptyScopedPreview.json() as any;
    assert.equal(emptyScopedPreview.status, 200);
    assert.equal(emptyScopedPreviewBody.expectedCount, 0, 'an empty Senior assignment scope remains empty instead of widening to all cadets');
    seniorAssignedCadetIds = ['synthetic-cadet-alpha'];

    sessionStatusOverride = 'CLOSED';
    const closedSession = await rosterRequest('synthetic-session-alpha', 'ADMIN_ANO');
    assert.equal(closedSession.status, 409, 'closed sessions cannot serve attendance rosters after visibility is established');
    sessionStatusOverride = null;

    // A Drill Instructor cannot use the ownership branch of the general list
    // policy to learn status for a session targeting an unassigned platoon.
    const unauthorizedOwnedSession = await rosterRequest('synthetic-session-owned-by-staff', 'DRILL_INSTRUCTOR');
    const nonexistentOwnedSession = await rosterRequest('synthetic-session-does-not-exist', 'DRILL_INSTRUCTOR');
    assert.equal(unauthorizedOwnedSession.status, 404);
    const nonexistentOwnedBody = await nonexistentOwnedSession.json();
    assert.deepEqual(await unauthorizedOwnedSession.json(), nonexistentOwnedBody);
    sessionStatusOverride = 'CLOSED';
    const closedUnauthorizedOwnedSession = await rosterRequest('synthetic-session-owned-by-staff', 'DRILL_INSTRUCTOR');
    assert.equal(closedUnauthorizedOwnedSession.status, 404, 'closed unauthorized sessions do not reveal their status');
    assert.deepEqual(await closedUnauthorizedOwnedSession.json(), nonexistentOwnedBody);
    sessionStatusOverride = null;

    // Write paths must apply the same session-visibility gate before revealing
    // status or performing attendance changes.
    for (const [label, request] of [
      ['manual marking', markRequest],
      ['bulk import', bulkImportRequest],
      ['session closure', endSessionRequest],
    ] as const) {
      const unauthorizedWrite = await request('synthetic-session-bravo', 'PLATOON_SENIOR');
      const missingWrite = await request('synthetic-session-does-not-exist', 'PLATOON_SENIOR');
      assert.equal(unauthorizedWrite.status, 404, `${label} conceals an unrelated session`);
      assert.deepEqual(await unauthorizedWrite.json(), await missingWrite.json(), `${label} returns the same response for unrelated and nonexistent sessions`);
    }

    const authorizedRoster = await rosterRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(authorizedRoster.status, 200, 'authorized Drill Instructor roster access continues to work');
    const body = await authorizedRoster.json() as any;
    assert.equal(body.success, true);
    assert.equal(body.sessionId, 'synthetic-session-alpha');
    assert.equal(body.totalEligible, 1);
    assert.deepEqual(body.cadets.map((cadet: any) => cadet.id), ['synthetic-cadet-alpha'], 'no unauthorized cadet records are returned');
    assert.deepEqual(body.cadets[0], {
      id: 'synthetic-cadet-alpha', fullName: 'Synthetic Alpha Cadet', regimentalNumber: 'TEST-A001',
      collegeRollNumber: 'TEST-ROLL-A001', platoonName: 'Alpha', attendanceStatus: 'PRESENT',
    });
    assert.deepEqual(Object.keys(lastCadetQuery.select).sort(), [
      'collegeRollNumber', 'fullName', 'id', 'platoonName', 'regimentalNumber', 'trainingAttendances',
    ].sort(), 'the roster selects no biometric template, descriptor, image, or score');
    assert.deepEqual(lastCadetQuery.where.id, { in: ['synthetic-cadet-alpha'] }, 'the roster is restricted to assigned cadets');

    // Session detail and live-stat routes enforce the same visibility scope.
    const visibleSeniorDetail = await sessionDetailRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(visibleSeniorDetail.status, 200);
    const visibleSeniorDetailBody = await visibleSeniorDetail.json() as any;
    assert.deepEqual(visibleSeniorDetailBody.session.attendance.map((record: any) => record.cadetId), ['synthetic-cadet-alpha']);
    const unrelatedSeniorDetail = await sessionDetailRequest('synthetic-session-bravo', 'SENIOR');
    const missingSeniorDetail = await sessionDetailRequest('synthetic-session-does-not-exist', 'SENIOR');
    assert.equal(unrelatedSeniorDetail.status, 404);
    const missingSeniorDetailBody = await missingSeniorDetail.json();
    assert.deepEqual(await unrelatedSeniorDetail.json(), missingSeniorDetailBody);

    const unrelatedPlatoonDetail = await sessionDetailRequest('synthetic-session-bravo', 'PLATOON_SENIOR');
    const missingPlatoonDetail = await sessionDetailRequest('synthetic-session-does-not-exist', 'PLATOON_SENIOR');
    assert.equal(unrelatedPlatoonDetail.status, 404);
    const missingPlatoonDetailBody = await missingPlatoonDetail.json();
    assert.deepEqual(await unrelatedPlatoonDetail.json(), missingPlatoonDetailBody);
    const adminDetail = await sessionDetailRequest('synthetic-session-bravo', 'ADMIN_ANO');
    assert.equal(adminDetail.status, 200, 'administrator detail access remains unrestricted');

    const authorizedSeniorAbsents = await absentListRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(authorizedSeniorAbsents.status, 200);
    const unrelatedSeniorAbsents = await absentListRequest('synthetic-session-bravo', 'SENIOR');
    const missingSeniorAbsents = await absentListRequest('synthetic-session-does-not-exist', 'SENIOR');
    assert.equal(unrelatedSeniorAbsents.status, 404);
    const missingSeniorAbsentsBody = await missingSeniorAbsents.json();
    assert.deepEqual(await unrelatedSeniorAbsents.json(), missingSeniorAbsentsBody);

    const authorizedSeniorNotifications = await notificationsRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(authorizedSeniorNotifications.status, 200);
    const authorizedNotificationsBody = await authorizedSeniorNotifications.json() as any;
    assert.deepEqual(authorizedNotificationsBody.notifications.map((item: any) => item.cadetId), ['synthetic-cadet-alpha']);
    const unrelatedSeniorNotifications = await notificationsRequest('synthetic-session-bravo', 'SENIOR');
    const missingSeniorNotifications = await notificationsRequest('synthetic-session-does-not-exist', 'SENIOR');
    assert.equal(unrelatedSeniorNotifications.status, 404);
    const missingSeniorNotificationsBody = await missingSeniorNotifications.json();
    assert.deepEqual(await unrelatedSeniorNotifications.json(), missingSeniorNotificationsBody);

    // Scoped reads must not persist a platoon-only present count into the
    // session-wide counter.
    const alphaSession = sessions[0];
    const priorExpectedCount = alphaSession.expectedCount;
    const priorPresentCount = alphaSession.presentCount;
    alphaSession.expectedCount = 0;
    alphaSession.presentCount = 0;
    const updatesBeforeStats = trainingSessionUpdateCalls;
    const visibleSeniorStats = await liveStatsRequest('synthetic-session-alpha', 'SENIOR');
    assert.equal(visibleSeniorStats.status, 200);
    const visibleSeniorStatsBody = await visibleSeniorStats.json() as any;
    assert.equal(visibleSeniorStatsBody.sessionStatus, 'ACTIVE');
    assert.equal(trainingSessionUpdateCalls, updatesBeforeStats, 'live statistics are read-only');
    alphaSession.expectedCount = priorExpectedCount;
    alphaSession.presentCount = priorPresentCount;
    const unrelatedSeniorStats = await liveStatsRequest('synthetic-session-bravo', 'SENIOR');
    const missingSeniorStats = await liveStatsRequest('synthetic-session-does-not-exist', 'SENIOR');
    assert.equal(unrelatedSeniorStats.status, 404);
    const missingSeniorStatsBody = await missingSeniorStats.json();
    assert.deepEqual(await unrelatedSeniorStats.json(), missingSeniorStatsBody);
    const unrelatedPlatoonStats = await liveStatsRequest('synthetic-session-bravo', 'PLATOON_SENIOR');
    assert.equal(unrelatedPlatoonStats.status, 404);

    const visibleDrillDetail = await sessionDetailRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(visibleDrillDetail.status, 200);
    const unauthorizedOwnedDrillDetail = await sessionDetailRequest('synthetic-session-owned-by-staff', 'DRILL_INSTRUCTOR');
    assert.equal(unauthorizedOwnedDrillDetail.status, 404);
    const authorizedDrillStats = await liveStatsRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(authorizedDrillStats.status, 200);
    const unauthorizedOwnedDrillStats = await liveStatsRequest('synthetic-session-owned-by-staff', 'DRILL_INSTRUCTOR');
    assert.equal(unauthorizedOwnedDrillStats.status, 404);

    sessionStatusOverride = 'CLOSED';
    const authorizedClosedDrillRoster = await rosterRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(authorizedClosedDrillRoster.status, 409, 'an authorized closed session retains its non-active response');
    const authorizedClosedDrillDetail = await sessionDetailRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(authorizedClosedDrillDetail.status, 200, 'authorized closed session detail remains available');
    const authorizedClosedDrillStats = await liveStatsRequest('synthetic-session-alpha', 'DRILL_INSTRUCTOR');
    assert.equal(authorizedClosedDrillStats.status, 200);
    assert.equal((await authorizedClosedDrillStats.json() as any).sessionStatus, 'CLOSED');
    sessionStatusOverride = null;

    // Manual session creation no longer queries or returns biometric enrollment presence.
    staffRole = 'ADMIN_ANO';
    const createResponse = {
      statusCode: 200, body: undefined as any,
      status(code: number) { this.statusCode = code; return this; },
      json(value: any) { this.body = value; },
    };
    const createSessionResponse = await fetch(`${base}/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenForRole('ADMIN_ANO')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ activity: 'Synthetic Manual Test', date: '2026-11-29', location: 'Synthetic Test Grounds' }),
    });
    createResponse.statusCode = createSessionResponse.status;
    createResponse.body = await createSessionResponse.json();
    assert.equal(createResponse.statusCode, 201, 'manual attendance session creation remains available');
    assert.equal(createResponse.body.eligibleCadets[0].id, 'synthetic-cadet-alpha');
    assert.equal(createdSessionData.targetPlatoon, 'Unit Contingent', 'operator assignment scopes the roster while the session remains shared');
    assert.equal('hasBiometrics' in createResponse.body.eligibleCadets[0], false);
    assert.equal('biometricTemplate' in lastCadetQuery.select, false);
    assert.equal('biometricTemplate' in createdSessionData, false);

    // Mirrors ManualRosterCadet in the reviewed frontend component.
    type ManualRosterFrontendContract = {
      id: string; fullName: string; regimentalNumber: string;
      collegeRollNumber?: string | null; platoonName?: string | null;
      attendanceStatus: 'PRESENT' | 'ABSENT' | 'EXCUSED' | null;
    };
    const frontendContract = body.cadets[0] as ManualRosterFrontendContract;
    assert.equal(frontendContract.id, 'synthetic-cadet-alpha');
    assert.equal(frontendContract.attendanceStatus, 'PRESENT');
    assert.ok(['PRESENT', 'ABSENT', 'EXCUSED', null].includes(frontendContract.attendanceStatus));
    console.log('PASS: session-list visibility is enforced for roster lookups, response contract matches the frontend, and manual attendance no longer exposes biometric enrollment presence.');
  } finally {
    await new Promise<void>((resolveClose, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolveClose()));
    (prisma.authSession.findFirst as any) = originals.authSessionFindFirst;
    (prisma as any).$transaction = originals.transaction;
    (prisma.auditLog.create as any) = originals.auditLogCreate;
    (prisma.user.findUnique as any) = originals.userFindUnique;
    (prisma.user.findMany as any) = originals.userFindMany;
    (prisma.trainingSession.findFirst as any) = originals.trainingSessionFindFirst;
    (prisma.trainingSession.findMany as any) = originals.trainingSessionFindMany;
    (prisma.trainingSession.findUnique as any) = originals.trainingSessionFindUnique;
    (prisma.trainingSession.create as any) = originals.trainingSessionCreate;
    (prisma.trainingSession.update as any) = originals.trainingSessionUpdate;
    (prisma.trainingAttendance.count as any) = originals.trainingAttendanceCount;
    (prisma.trainingAttendance.findMany as any) = originals.trainingAttendanceFindMany;
    (prisma.leave.findMany as any) = originals.leaveFindMany;
    (prisma.attendanceNotification.findMany as any) = originals.attendanceNotificationFindMany;
    (prisma.user.count as any) = originals.userCount;
    (prisma.drillInstructorAssignment.findMany as any) = originals.drillAssignmentsFindMany;
    (prisma.platoonSeniorAssignment.findMany as any) = originals.platoonSeniorAssignmentsFindMany;
    (prisma.seniorAssignment.findMany as any) = originals.seniorAssignmentsFindMany;
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
