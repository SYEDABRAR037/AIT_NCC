import './test-isolation-guard';
import assert from 'assert';
import { prisma } from '../db';
import * as attendanceNotifications from '../services/attendanceNotification.service';
import { updateCadetCategoriesBulk } from '../controllers/admin.controller';
import { buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import {
  bulkImportAttendance,
  createAttendanceSession,
  endAttendanceSession,
  getSessionEligibleCadets,
  getAttendanceSessionReport,
  getSessionNotificationsLedger,
  markAttendance,
  setAttendanceSessionPaused,
} from '../controllers/attendance.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

const runId = process.env.NCC_ATTENDANCE_IT_RUN_ID || '';
const expectedDatabase = process.env.NCC_ATTENDANCE_IT_DATABASE_NAME || '';
const expectedRole = process.env.NCC_ATTENDANCE_IT_DATABASE_ROLE || '';
const runPrefix = runId.replace(/-/g, '');

async function createUser(role: string, label: string, platoonName: string, cadetCategory?: 'SW' | 'SD' | null) {
  return prisma.user.create({
    data: {
      fullName: `Synthetic ${label}`,
      regimentalNumber: `TEST-${runPrefix.slice(0, 8)}-${label}`,
      collegeRollNumber: `ROLL-${runPrefix.slice(0, 8)}-${label}`,
      email: `${label.toLowerCase()}-${runPrefix}@attendance-test.invalid`,
      phone: null,
      year: 'Test Year',
      branch: 'Test Branch',
      platoonName,
      passwordHash: 'synthetic-test-only-not-a-login-hash',
      role: role as any,
      status: 'ACTIVE',
      emailVerified: true,
      ...(role === 'CADET' ? { cadetCategory: cadetCategory ?? null } : {}),
    },
  });
}

async function createSession(actor: any, targetPlatoon: string, activity = 'Disposable PostgreSQL attendance integration') {
  const result = response();
  await createAttendanceSession({
    user: actor,
    body: {
      activity,
      title: 'Synthetic attendance integration',
      date: '2026-11-29',
      targetPlatoon,
      location: 'Disposable test grounds',
    },
  } as any, result as any);
  assert.strictEqual(result.statusCode, 201, `session creation returns success (HTTP ${result.statusCode})`);
  const sessionId = result.body.session.id as string;
  const stored = await prisma.trainingSession.findUnique({ where: { id: sessionId } });
  assert.ok(stored, 'session is persisted');
  return stored!;
}

async function run(): Promise<void> {
  assert.match(runId, /^[0-9a-f-]{36}$/i, 'a unique per-run identity is required');
  assert.strictEqual(expectedDatabase, `ncc_attendance_test_${runPrefix}`);
  assert.strictEqual(expectedRole, `ncc_it_${runPrefix}`);
  assert.ok(process.env.ALLOW_DISPOSABLE_TEST_DB === 'true');
  assert.ok(process.env.NCC_DISPOSABLE_DB_CONFIRMATION);

  const parsed = new URL(process.env.DISPOSABLE_TEST_DATABASE_URL || '');
  assert.ok(['127.0.0.1', '::1', 'localhost'].includes(parsed.hostname));
  assert.strictEqual(decodeURIComponent(parsed.username), expectedRole);
  assert.strictEqual(parsed.pathname.slice(1), expectedDatabase);

  // This is the first database query in the process. Do not create fixtures or
  // run any test operation until the server, role, database and major match.
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverVersion: string }>>`
    SELECT current_database()::text AS "databaseName",
      current_user::text AS "roleName",
      version()::text AS "serverVersion"
  `;
  assert.strictEqual(identity.databaseName, expectedDatabase);
  assert.strictEqual(identity.roleName, expectedRole);
  assert.match(identity.serverVersion, /^PostgreSQL 17\./);

  const oldPresentNotifications = attendanceNotifications.triggerPresentAttendanceNotifications;
  const oldAbsentNotifications = attendanceNotifications.triggerAbsentAttendanceNotifications;
  let absentNotificationCalls = 0;
  (attendanceNotifications as any).triggerPresentAttendanceNotifications = async () => ({ smsQueued: false, whatsappQueued: false });
  (attendanceNotifications as any).triggerAbsentAttendanceNotifications = async () => {
    absentNotificationCalls += 1;
    return { smsQueued: false, whatsappQueued: false };
  };

  try {
    const suffix = runPrefix.slice(0, 8);
    const alpha = await prisma.platoon.create({ data: { name: `IT-Alpha-${suffix}` } });
    const bravo = await prisma.platoon.create({ data: { name: `IT-Bravo-${suffix}` } });
    const admin = await createUser('ADMIN_ANO', 'Admin', alpha.name);
    const senior = await createUser('SENIOR', 'Senior', alpha.name);
    const seniorMulti = await createUser('SENIOR', 'SeniorMulti', alpha.name);
    const seniorUnassigned = await createUser('SENIOR', 'SeniorUnassigned', alpha.name);
    const platoonSenior = await createUser('PLATOON_SENIOR', 'PlatoonSenior', alpha.name);
    const drillInstructor = await createUser('DRILL_INSTRUCTOR', 'DrillInstructor', alpha.name);
    const cadetAlpha = await createUser('CADET', 'CadetAlpha', alpha.name, 'SW');
    const cadetAlphaTwo = await createUser('CADET', 'CadetAlphaTwo', alpha.name, 'SD');
    const cadetBravo = await createUser('CADET', 'CadetBravo', bravo.name);
    await prisma.seniorAssignment.create({ data: { seniorId: senior.id, cadetId: cadetAlpha.id } });
    await prisma.seniorAssignment.createMany({ data: [
      { seniorId: seniorMulti.id, cadetId: cadetAlphaTwo.id },
      { seniorId: seniorMulti.id, cadetId: cadetBravo.id },
    ] });
    await prisma.platoonSeniorAssignment.create({ data: { platoonSeniorId: platoonSenior.id, platoonId: alpha.id } });
    await prisma.drillInstructorAssignment.create({ data: { drillInstructorId: drillInstructor.id, platoonId: alpha.id } });

    const adminActor = { id: admin.id, role: admin.role, fullName: admin.fullName, platoonName: admin.platoonName };
    const seniorActor = { id: senior.id, role: senior.role, fullName: senior.fullName, platoonName: senior.platoonName };
    const platoonSeniorActor = { id: platoonSenior.id, role: platoonSenior.role, fullName: platoonSenior.fullName, platoonName: platoonSenior.platoonName };
    const drillInstructorActor = { id: drillInstructor.id, role: drillInstructor.role, fullName: drillInstructor.fullName, platoonName: drillInstructor.platoonName };
    const unassignedSeniorActor = { id: seniorUnassigned.id, role: seniorUnassigned.role, fullName: seniorUnassigned.fullName, platoonName: seniorUnassigned.platoonName };

    const categoryBulk = response();
    await updateCadetCategoriesBulk({ user: adminActor, body: {
      cadetIds: [cadetAlpha.id, cadetBravo.id], cadetCategory: 'SW', evidenceReference: `TEST-NCC-${runPrefix}`,
    } } as any, categoryBulk as any);
    assert.strictEqual(categoryBulk.statusCode, 200, 'ANO/Admin can bulk assign verified categories to active synthetic cadets');
    assert.strictEqual(categoryBulk.body.updatedCount, 2);
    const categoryAuditRows = await prisma.auditLog.findMany({ where: {
      action: 'CADET_CATEGORY_UPDATED', targetId: { in: [cadetAlpha.id, cadetBravo.id] },
    } });
    assert.strictEqual(categoryAuditRows.length, 2, 'bulk category assignment writes one audit record per cadet');
    assert(categoryAuditRows.every((row) => row.details?.includes(`TEST-NCC-${runPrefix}`)), 'classification evidence reference is retained in the audit');
    const unauthorizedCategoryChange = response();
    await updateCadetCategoriesBulk({ user: seniorActor, body: {
      cadetIds: [cadetAlpha.id], cadetCategory: 'SD', evidenceReference: `TEST-NCC-${runPrefix}`,
    } } as any, unauthorizedCategoryChange as any);
    assert.strictEqual(unauthorizedCategoryChange.statusCode, 403, 'only ANO/Admin can bulk assign SW/SD');
    assert.strictEqual((await prisma.user.findUnique({ where: { id: cadetAlpha.id } }))?.cadetCategory, 'SW');
    const sdAssignment = response();
    await updateCadetCategoriesBulk({ user: adminActor, body: {
      cadetIds: [cadetAlphaTwo.id], cadetCategory: 'SD', evidenceReference: `TEST-NCC-SD-${runPrefix}`,
    } } as any, sdAssignment as any);
    assert.strictEqual(sdAssignment.statusCode, 200);
    assert.strictEqual((await prisma.user.findUnique({ where: { id: cadetAlphaTwo.id } }))?.cadetCategory, 'SD');

    // PostgreSQL 17 schema integration for the local-volunteer biometric
    // persistence contract. All identities and embeddings are synthetic.
    const consent = await prisma.biometricConsent.create({ data: {
      subjectCadetId: cadetAlpha.id,
      purpose: 'ATTENDANCE_1_TO_1',
      providerType: 'SUBJECT',
      policyVersion: 'local-volunteer-test-v1',
      policyTextHash: 'synthetic-policy-hash',
    } });
    const testKeyring = { activeKeyId: 'pg17-test', keys: { 'pg17-test': Buffer.alloc(32, 19) } };
    const syntheticEmbedding = Array.from({ length: 128 }, (_, index) => index === 0 ? 1 : 0);
    const biometricPayload = buildBiometricPayload(syntheticEmbedding, cadetAlpha.id, { id: platoonSenior.id, role: 'PLATOON_SENIOR' }, {
      modelName: 'synthetic-pg17-fixture', modelVersion: 'test-only', consentPolicyVersion: consent.policyVersion,
    }, SFACE_DESCRIPTOR_FORMAT);
    biometricPayload.captureStatus = 'SERVER_VERIFIED';
    biometricPayload.consent = {
      purpose: consent.purpose,
      policyVersion: consent.policyVersion,
      consentedAt: consent.consentedAt.toISOString(),
      subjectId: cadetAlpha.id,
      recordedById: platoonSenior.id,
      recordedByRole: 'PLATOON_SENIOR',
    };
    const encryptedSyntheticTemplate = encryptBiometricPayload(biometricPayload, cadetAlpha.id, testKeyring);
    await prisma.$transaction([
      prisma.biometricTemplate.create({ data: { cadetId: cadetAlpha.id, descriptor: encryptedSyntheticTemplate, photoSnapshot: null, registeredBy: 'TEST_ONLY' } }),
      prisma.biometricEnrollment.create({ data: {
        cadetId: cadetAlpha.id, consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encryptedSyntheticTemplate,
        providerId: 'synthetic-pg17-test', enrolledByUserId: platoonSenior.id, enrolledAt: new Date(),
      } }),
    ]);
    const persistedTemplate = await prisma.biometricTemplate.findUnique({ where: { cadetId: cadetAlpha.id } });
    const persistedEnrollment = await prisma.biometricEnrollment.findUnique({ where: { cadetId: cadetAlpha.id } });
    assert.ok(persistedTemplate?.descriptor.startsWith('nccbio:v1:'));
    assert.ok(persistedEnrollment?.encryptedTemplate?.startsWith('nccbio:v1:'));
    assert(!persistedTemplate!.descriptor.includes(cadetAlpha.id));
    assert.deepStrictEqual(decryptBiometricPayload(persistedTemplate!.descriptor, cadetAlpha.id, testKeyring).descriptor, syntheticEmbedding);
    assert.strictEqual(persistedEnrollment?.consentGrantId, consent.id);
    console.log('[PASS] PostgreSQL 17 biometric schema stores only AES-256-GCM synthetic descriptors and links them to subject consent.');

    // Legacy sessions may carry a timestamp rather than UTC midnight. Its
    // Indian calendar date must collide/reuse with a date-only request.
    const legacyTimestampSession = await prisma.trainingSession.create({
      data: {
        title: 'Legacy timestamp fall-in', activity: 'Legacy timestamp fall-in',
        timing: '0600 - 0730 hrs', startTime: '06:00', location: 'Disposable test grounds',
        focus: 'Manual attendance muster', conductedBy: admin.id, creatorRole: 'ADMIN_ANO',
        targetPlatoon: 'Unit Contingent', status: 'ACTIVE', expectedCount: 0, presentCount: 0, absentCount: 0,
        date: new Date('2026-11-28T20:00:00.000Z'),
      },
    });
    const legacyReuse = response();
    await createAttendanceSession({
      user: adminActor,
      body: { activity: 'Legacy timestamp fall-in', title: 'Later date-only request', date: '2026-11-29', location: 'Disposable test grounds' },
    } as any, legacyReuse as any);
    assert.strictEqual(legacyReuse.statusCode, 200, 'same Indian calendar date reuses the legacy timestamp session');
    assert.strictEqual(legacyReuse.body.reused, true);
    assert.strictEqual(legacyReuse.body.session.id, legacyTimestampSession.id);

    const alphaSession = await createSession(adminActor, alpha.name, 'Eligible roster session');
    const roster = response();
    await getSessionEligibleCadets({ params: { sessionId: alphaSession.id }, user: seniorActor } as any, roster as any);
    assert.strictEqual(roster.statusCode, 200, `assigned Senior roster is visible (HTTP ${roster.statusCode})`);
    assert.deepStrictEqual(roster.body.cadets.map((cadet: any) => cadet.id), [cadetAlpha.id], 'Senior roster contains only its current assignment');
    assert.strictEqual(roster.body.cadets[0].attendanceStatus, null, 'newly eligible cadet has no attendance mark');

    for (const actor of [platoonSeniorActor, drillInstructorActor]) {
      const assignedRoster = response();
      await getSessionEligibleCadets({ params: { sessionId: alphaSession.id }, user: actor } as any, assignedRoster as any);
      assert.strictEqual(assignedRoster.statusCode, 200, `${actor.role} assigned roster is visible (HTTP ${assignedRoster.statusCode})`);
      assert.deepStrictEqual(assignedRoster.body.cadets.map((cadet: any) => cadet.id).sort(), [cadetAlpha.id, cadetAlphaTwo.id].sort(), `${actor.role} roster contains only its assigned platoon`);
    }

    const outOfScopeSession = await createSession(adminActor, bravo.name, 'Unassigned operator visibility session');
    const concealed = response();
    await getSessionEligibleCadets({ params: { sessionId: outOfScopeSession.id }, user: unassignedSeniorActor } as any, concealed as any);
    const nonexistent = response();
    await getSessionEligibleCadets({ params: { sessionId: '00000000-0000-4000-8000-000000000000' }, user: seniorActor } as any, nonexistent as any);
    assert.strictEqual(concealed.statusCode, 404, 'Senior without a current cadet assignment cannot discover a shared session');
    assert.strictEqual(concealed.statusCode, nonexistent.statusCode, 'unauthorized and nonexistent sessions are concealed equally');
    for (const actor of [platoonSeniorActor, drillInstructorActor]) {
      const assignedSharedRoster = response();
      await getSessionEligibleCadets({ params: { sessionId: outOfScopeSession.id }, user: actor } as any, assignedSharedRoster as any);
      assert.strictEqual(assignedSharedRoster.statusCode, 200, `${actor.role} can see the shared fall-in session`);
      assert.deepStrictEqual(assignedSharedRoster.body.cadets.map((cadet: any) => cadet.id).sort(), [cadetAlpha.id, cadetAlphaTwo.id].sort(), `${actor.role} roster is restricted to Alpha despite a client target preference`);
    }

    const firstMark = response();
    await markAttendance({
      params: { sessionId: alphaSession.id }, body: { cadetId: cadetAlpha.id, status: 'PRESENT' }, user: seniorActor,
    } as any, firstMark as any);
    assert.strictEqual(firstMark.statusCode, 200);
    const persisted = await prisma.trainingAttendance.findUnique({
      where: { sessionId_cadetId: { sessionId: alphaSession.id, cadetId: cadetAlpha.id } },
    });
    assert.strictEqual(persisted?.status, 'PRESENT');
    assert.strictEqual(persisted?.verificationMethod, 'MANUAL_AUDITED');
    assert.strictEqual(await prisma.auditLog.count({ where: { targetId: persisted?.id, action: 'ATTENDANCE_MARKED_PRESENT' } }), 1);
    const freshSession = await prisma.trainingSession.findUnique({ where: { id: alphaSession.id } });
    assert.strictEqual(freshSession?.presentCount, 1);

    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const syntheticScan = response();
      await markAttendance({
        params: { sessionId: alphaSession.id },
        body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT', simulationOnly: true },
        user: adminActor,
      } as any, syntheticScan as any);
      assert.strictEqual(syntheticScan.statusCode, 200);
      assert.strictEqual(syntheticScan.body.simulationOnly, true);
      const simulatedRecord = await prisma.trainingAttendance.findUnique({
        where: { sessionId_cadetId: { sessionId: alphaSession.id, cadetId: cadetAlphaTwo.id } },
      });
      assert.strictEqual(simulatedRecord?.verificationMethod, 'SIMULATION_TEST');
      assert.strictEqual(await prisma.auditLog.count({ where: { targetId: simulatedRecord?.id, action: 'ATTENDANCE_SIMULATION_TEST_MARKED' } }), 1);
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }

    const closureSession = await createSession(adminActor, alpha.name, 'Closure and audit session');
    const closurePresent = response();
    await markAttendance({
      params: { sessionId: closureSession.id }, body: { cadetId: cadetAlpha.id, status: 'PRESENT' }, user: adminActor,
    } as any, closurePresent as any);
    assert.strictEqual(closurePresent.statusCode, 200);
    const pause = response();
    await setAttendanceSessionPaused({ params: { sessionId: closureSession.id }, body: { paused: true }, user: adminActor } as any, pause as any);
    assert.strictEqual(pause.statusCode, 200);
    assert.strictEqual((await prisma.trainingSession.findUnique({ where: { id: closureSession.id } }))?.status, 'PAUSED');
    const pausedMark = response();
    await markAttendance({
      params: { sessionId: closureSession.id }, body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT' }, user: adminActor,
    } as any, pausedMark as any);
    assert.strictEqual(pausedMark.statusCode, 409, 'attendance cannot be marked while paused');
    const resume = response();
    await setAttendanceSessionPaused({ params: { sessionId: closureSession.id }, body: { paused: false }, user: adminActor } as any, resume as any);
    assert.strictEqual(resume.statusCode, 200);
    const pauseBeforeClose = response();
    await setAttendanceSessionPaused({ params: { sessionId: closureSession.id }, body: { paused: true }, user: adminActor } as any, pauseBeforeClose as any);
    assert.strictEqual(pauseBeforeClose.statusCode, 200);
    const closure = response();
    await endAttendanceSession({ params: { sessionId: closureSession.id }, user: adminActor } as any, closure as any);
    assert.strictEqual(closure.statusCode, 200);
    assert.strictEqual(closure.body.session.status, 'CLOSED');
    assert.deepStrictEqual(closure.body.summary, {
      expected: 3,
      totalRoster: 3,
      present: 1,
      absent: 2,
      totalAbsent: 2,
      excused: 0,
      unexcusedCount: 2,
      excusedCount: 0,
      absentNotifications: { smsQueued: 2, whatsappQueued: 2 },
    }, 'Admin closure summary includes the whole unit reporting roster');
    const closureFresh = await prisma.trainingSession.findUnique({ where: { id: closureSession.id } });
    assert.strictEqual(closureFresh?.presentCount, 1);
    assert.strictEqual(closureFresh?.absentCount, 2);
    assert.strictEqual(await prisma.trainingAttendance.count({ where: { sessionId: closureSession.id, cadetId: cadetAlphaTwo.id, status: 'ABSENT' } }), 1);
    assert.strictEqual(await prisma.auditLog.count({ where: { targetId: closureSession.id, action: 'ATTENDANCE_SESSION_FINALIZED' } }), 1);
    assert.strictEqual(absentNotificationCalls, 2, 'absence notification hook runs for unit roster only after successful closure');

    // A unit-wide fall-in can be created by a Senior and operated by the
    // assigned Platoon Senior. Closure reconciles the unit roster, while each
    // response/report remains restricted to the caller's current assignments.
    const sharedSession = await createSession(seniorActor, alpha.name, 'Shared operator fall-in');
    const platoonSeniorMark = response();
    await markAttendance({
      params: { sessionId: sharedSession.id },
      body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT' },
      user: platoonSeniorActor,
    } as any, platoonSeniorMark as any);
    assert.strictEqual(platoonSeniorMark.statusCode, 200);
    const nonCreatorPause = response();
    await setAttendanceSessionPaused({ params: { sessionId: sharedSession.id }, body: { paused: true }, user: platoonSeniorActor } as any, nonCreatorPause as any);
    assert.strictEqual(nonCreatorPause.statusCode, 200, 'currently assigned non-creator may pause the shared session');
    assert.strictEqual((await prisma.trainingSession.findUnique({ where: { id: sharedSession.id } }))?.status, 'PAUSED');
    const pausedSharedMark = response();
    await markAttendance({ params: { sessionId: sharedSession.id }, body: { cadetId: cadetAlpha.id, status: 'PRESENT' }, user: seniorActor } as any, pausedSharedMark as any);
    assert.strictEqual(pausedSharedMark.statusCode, 409, 'paused shared session rejects marks from the creator too');
    const nonCreatorResume = response();
    await setAttendanceSessionPaused({ params: { sessionId: sharedSession.id }, body: { paused: false }, user: platoonSeniorActor } as any, nonCreatorResume as any);
    assert.strictEqual(nonCreatorResume.statusCode, 200, 'non-creator resume is explicit and authorized');
    const sharedClosure = response();
    await endAttendanceSession({ params: { sessionId: sharedSession.id }, user: platoonSeniorActor } as any, sharedClosure as any);
    assert.strictEqual(sharedClosure.statusCode, 200);
    console.log('[PASS] PostgreSQL 17 non-creator assigned Platoon Senior can pause, explicit-resume, and close the shared session.');
    assert.deepStrictEqual(sharedClosure.body.summary, {
      expected: 2, totalRoster: 2, present: 1, absent: 1, totalAbsent: 1,
      excused: 0, unexcusedCount: 1, excusedCount: 0,
      absentNotifications: { smsQueued: 2, whatsappQueued: 2 },
    }, 'non-creator closure is scoped to the assigned platoon while notification reconciliation remains unit-wide');
    assert(!JSON.stringify(sharedClosure.body.absentCadets).includes(cadetBravo.id));
    assert.strictEqual((await prisma.trainingAttendance.findUnique({
      where: { sessionId_cadetId: { sessionId: sharedSession.id, cadetId: cadetAlphaTwo.id } },
    }))?.status, 'PRESENT', 'creator closure preserves attendance recorded by the second authorized operator');
    assert.strictEqual((await prisma.trainingAttendance.findUnique({
      where: { sessionId_cadetId: { sessionId: sharedSession.id, cadetId: cadetBravo.id } },
    }))?.status, 'ABSENT', 'unit reconciliation closes the other roster without exposing its details to the Senior');
    const sharedReport = response();
    await getAttendanceSessionReport({ params: { sessionId: sharedSession.id }, user: platoonSeniorActor } as any, sharedReport as any);
    assert.strictEqual(sharedReport.statusCode, 200);
    assert.deepStrictEqual(sharedReport.body.report.records.map((record: any) => record.cadetId).sort(), [cadetAlpha.id, cadetAlphaTwo.id].sort());
    assert.strictEqual(sharedReport.body.report.counts.present, 1);
    assert.strictEqual(sharedReport.body.report.counts.absent, 1);
    assert.strictEqual(sharedReport.body.report.swSd.seniorWing.absent, 1, 'SW category report counts the unmarked SW cadet as absent after closure');
    assert.strictEqual(sharedReport.body.report.swSd.seniorDivision.present, 1, 'SD category report counts the marked SD cadet as present');
    assert.strictEqual(sharedReport.body.report.swSd.unclassified, 0, 'classified roster has no unclassified cadets');
    assert.strictEqual(sharedReport.body.report.swSd.totalPresent, sharedReport.body.report.counts.present, 'SW + SD + unclassified present equals total present');
    assert(!JSON.stringify(sharedReport.body).includes(cadetBravo.id));

    const unclassifiedCadet = await createUser('CADET', 'UnclassifiedPresent', alpha.name);
    const unclassifiedSession = await createSession(adminActor, alpha.name, 'Unclassified category report session');
    await prisma.trainingAttendance.create({ data: {
      sessionId: unclassifiedSession.id, cadetId: unclassifiedCadet.id, status: 'MANUAL_PRESENT',
      verificationMethod: 'MANUAL_AUDITED', verificationStatus: 'VERIFIED', verifiedBy: adminActor.id,
    } });
    const unclassifiedReport = response();
    await getAttendanceSessionReport({ params: { sessionId: unclassifiedSession.id }, user: adminActor } as any, unclassifiedReport as any);
    assert.strictEqual(unclassifiedReport.statusCode, 200);
    assert.strictEqual(unclassifiedReport.body.report.swSd.unclassified, 1);
    assert.strictEqual(unclassifiedReport.body.report.swSd.unclassifiedPresent, 1, 'unclassified MANUAL_PRESENT remains counted in the overall report');
    assert.strictEqual(unclassifiedReport.body.report.swSd.totalPresent, unclassifiedReport.body.report.counts.present);
    assert.strictEqual(unclassifiedReport.body.report.counts.present, 1);

    // Approved leave before and during an open session stays outside the
    // mark-present roster, but remains in the full closure/report roster.
    const leaveBefore = await createUser('CADET', 'LeaveBefore', alpha.name);
    const leaveDuring = await createUser('CADET', 'LeaveDuring', alpha.name);
    const unmarkedCadet = await createUser('CADET', 'LeaveMixAbsent', alpha.name);
    const leaveStart = new Date('2026-11-29T00:00:00.000Z');
    const leaveEnd = new Date('2026-11-29T23:59:59.999Z');
    await prisma.leave.create({ data: {
      cadetId: leaveBefore.id, leaveType: 'Medical', startDate: leaveStart, endDate: leaveEnd,
      reason: 'Synthetic approved leave before session', status: 'APPROVED', finalDecisionBy: admin.id,
    } });
    const leaveSession = await createSession(adminActor, alpha.name, 'Approved leave reconciliation session');
    assert.strictEqual(leaveSession.expectedCount, 6, 'unit session expected count excludes pre-approved leave but includes all markable cadets');
    const leaveSessionPresent = response();
    await markAttendance({
      params: { sessionId: leaveSession.id }, body: { cadetId: cadetAlpha.id, status: 'PRESENT' }, user: adminActor,
    } as any, leaveSessionPresent as any);
    assert.strictEqual(leaveSessionPresent.statusCode, 200);
    await prisma.leave.create({ data: {
      cadetId: cadetAlpha.id, leaveType: 'Medical', startDate: leaveStart, endDate: leaveEnd,
      reason: 'Synthetic leave approved after attendance', status: 'APPROVED', finalDecisionBy: admin.id,
    } });
    await prisma.leave.create({ data: {
      cadetId: leaveDuring.id, leaveType: 'Academic', startDate: leaveStart, endDate: leaveEnd,
      reason: 'Synthetic leave approved during open session', status: 'APPROVED', finalDecisionBy: admin.id,
    } });
    const markableAfterLeave = response();
    await getSessionEligibleCadets({ params: { sessionId: leaveSession.id }, user: adminActor } as any, markableAfterLeave as any);
    assert.strictEqual(markableAfterLeave.statusCode, 200);
    assert(!markableAfterLeave.body.cadets.some((cadet: any) => cadet.id === leaveBefore.id || cadet.id === leaveDuring.id));

    const leaveClosure = response();
    await endAttendanceSession({ params: { sessionId: leaveSession.id }, user: adminActor } as any, leaveClosure as any);
    assert.strictEqual(leaveClosure.statusCode, 200);
    assert.deepStrictEqual({
      expected: leaveClosure.body.summary.expected,
      totalRoster: leaveClosure.body.summary.totalRoster,
      present: leaveClosure.body.summary.present,
      absent: leaveClosure.body.summary.absent,
      excused: leaveClosure.body.summary.excusedCount,
    }, { expected: 5, totalRoster: 7, present: 1, absent: 4, excused: 2 }, 'leave closure reconciles all currently approved unit cadets');
    assert.strictEqual((await prisma.trainingAttendance.findUnique({ where: { sessionId_cadetId: { sessionId: leaveSession.id, cadetId: leaveBefore.id } } }))?.status, 'EXCUSED');
    assert.strictEqual((await prisma.trainingAttendance.findUnique({ where: { sessionId_cadetId: { sessionId: leaveSession.id, cadetId: leaveDuring.id } } }))?.status, 'EXCUSED');
    assert.strictEqual((await prisma.trainingAttendance.findUnique({ where: { sessionId_cadetId: { sessionId: leaveSession.id, cadetId: cadetAlpha.id } } }))?.status, 'PRESENT', 'an existing PRESENT record takes precedence over subsequently approved leave');
    assert.strictEqual((await prisma.trainingAttendance.findUnique({ where: { sessionId_cadetId: { sessionId: leaveSession.id, cadetId: unmarkedCadet.id } } }))?.status, 'ABSENT');

    const freshLeaveReport = response();
    await getAttendanceSessionReport({ params: { sessionId: leaveSession.id }, user: adminActor } as any, freshLeaveReport as any);
    assert.strictEqual(freshLeaveReport.statusCode, 200);
    assert.deepStrictEqual({
      totalRoster: freshLeaveReport.body.report.counts.totalRoster,
      eligible: freshLeaveReport.body.report.counts.eligible,
      expected: freshLeaveReport.body.report.counts.expected,
      present: freshLeaveReport.body.report.counts.present,
      absent: freshLeaveReport.body.report.counts.absent,
      excused: freshLeaveReport.body.report.counts.excused,
      percentage: freshLeaveReport.body.report.counts.percentage,
    }, { totalRoster: 7, eligible: 5, expected: 5, present: 1, absent: 4, excused: 2, percentage: 20 }, 'fresh report matches persisted unit reconciliation');
    assert.deepStrictEqual(freshLeaveReport.body.report.records.map((row: any) => row.status).sort(), ['ABSENT', 'ABSENT', 'ABSENT', 'ABSENT', 'EXCUSED', 'EXCUSED', 'PRESENT']);

    const scopedLeaveReport = response();
    await getAttendanceSessionReport({ params: { sessionId: leaveSession.id }, user: seniorActor } as any, scopedLeaveReport as any);
    assert.strictEqual(scopedLeaveReport.statusCode, 200);
    assert.deepStrictEqual(scopedLeaveReport.body.report.records.map((row: any) => row.cadetId), [cadetAlpha.id]);
    assert(!JSON.stringify(scopedLeaveReport.body).includes(leaveBefore.id), 'out-of-scope cadets are absent from scoped reports');

    const duplicate = response();
    await markAttendance({
      params: { sessionId: alphaSession.id }, body: { cadetId: cadetAlpha.id, status: 'PRESENT' }, user: seniorActor,
    } as any, duplicate as any);
    assert.strictEqual(duplicate.statusCode, 409);
    assert.strictEqual(await prisma.trainingAttendance.count({ where: { sessionId: alphaSession.id, cadetId: cadetAlpha.id } }), 1);

    const concurrentMarkSession = await createSession(adminActor, alpha.name, 'Concurrent marking session');
    const concurrentMarkResponses = [response(), response()];
    await Promise.all(concurrentMarkResponses.map((result) => markAttendance({
      params: { sessionId: concurrentMarkSession.id },
      body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT' },
      user: adminActor,
    } as any, result as any)));
    assert.deepStrictEqual(concurrentMarkResponses.map((result) => result.statusCode).sort(), [200, 409]);
    assert.strictEqual(await prisma.trainingAttendance.count({ where: { sessionId: concurrentMarkSession.id, cadetId: cadetAlphaTwo.id } }), 1);
    assert.strictEqual(await prisma.auditLog.count({
      where: { action: 'ATTENDANCE_MARKED_PRESENT', details: { contains: concurrentMarkSession.id } },
    }), 1);
    assert.strictEqual((await prisma.trainingSession.findUnique({ where: { id: concurrentMarkSession.id } }))?.presentCount, 1);

    const bulkSession = await createSession(adminActor, bravo.name, 'Bulk attendance session');
    const bulk = response();
    await bulkImportAttendance({
      body: { sessionId: bulkSession.id, records: [{ regimentalNumber: cadetBravo.regimentalNumber, status: 'PRESENT' }] },
      user: adminActor,
    } as any, bulk as any);
    assert.strictEqual(bulk.statusCode, 200);
    assert.strictEqual(bulk.body.successCount, 1);
    assert.strictEqual(await prisma.trainingAttendance.count({ where: { sessionId: bulkSession.id, cadetId: cadetBravo.id, status: 'PRESENT' } }), 1);
    assert.strictEqual(await prisma.auditLog.count({ where: { action: 'ATTENDANCE_MARKED_PRESENT', details: { contains: bulkSession.id } } }), 1);
    const bulkCount = await prisma.trainingAttendance.count({ where: { sessionId: bulkSession.id, status: 'PRESENT' } });
    assert.strictEqual((await prisma.trainingSession.findUnique({ where: { id: bulkSession.id } }))?.presentCount, bulkCount);

    // Inject an audit sink failure after real attendance/session writes. The
    // enclosing Prisma transaction must roll those writes back in PostgreSQL.
    const rollbackSession = await createSession(adminActor, alpha.name, 'Rollback verification session');
    const originalTransaction = prisma.$transaction.bind(prisma);
    (prisma as any).$transaction = (callback: any, options?: any) => originalTransaction((tx: any) => callback(new Proxy(tx, {
      get(target, property, receiver) {
        if (property === 'auditLog') {
          return new Proxy(target.auditLog, {
            get(model, method, modelReceiver) {
              if (method === 'create') return async () => { throw new Error('Synthetic audit failure'); };
              return Reflect.get(model, method, modelReceiver);
            },
          });
        }
        return Reflect.get(target, property, receiver);
      },
    })), options);
    try {
      const rollback = response();
      await markAttendance({
        params: { sessionId: rollbackSession.id }, body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT' }, user: adminActor,
      } as any, rollback as any);
      assert.strictEqual(rollback.statusCode, 500);
      assert.strictEqual(await prisma.trainingAttendance.count({ where: { sessionId: rollbackSession.id } }), 0);
      assert.strictEqual((await prisma.trainingSession.findUnique({ where: { id: rollbackSession.id } }))?.presentCount, 0);
    } finally {
      (prisma as any).$transaction = originalTransaction;
    }

    // Concurrent manual marking and closure share a conditional row claim.
    const raceSession = await createSession(adminActor, alpha.name, 'Concurrent mark close race session');
    const markRace = response();
    const closeRace = response();
    await Promise.all([
      markAttendance({ params: { sessionId: raceSession.id }, body: { cadetId: cadetAlphaTwo.id, status: 'PRESENT' }, user: adminActor } as any, markRace as any),
      endAttendanceSession({ params: { sessionId: raceSession.id }, user: adminActor } as any, closeRace as any),
    ]);
    assert.ok([200, 409].includes(markRace.statusCode));
    assert.ok([200, 409].includes(closeRace.statusCode));
    assert.ok(markRace.statusCode === 200 || closeRace.statusCode === 200, 'at least one serialized operation commits');
    const raceStored = await prisma.trainingSession.findUnique({ where: { id: raceSession.id } });
    const actualPresent = await prisma.trainingAttendance.count({ where: { sessionId: raceSession.id, status: 'PRESENT' } });
    assert.strictEqual(raceStored?.presentCount, actualPresent);
    if (raceStored?.status === 'CLOSED') {
      assert.ok(markRace.statusCode === 409 || actualPresent === 1, 'a mark succeeding before closure is reflected in closed totals');
    }

    // A mixed session ledger is scoped at query time and remains scoped after
    // serialization for both Senior and Platoon Senior operators.
    const mixedSession = await createSession(adminActor, 'Unit Contingent', 'Mixed roster ledger session');
    await prisma.trainingAttendance.createMany({ data: [
      { sessionId: mixedSession.id, cadetId: cadetAlpha.id, status: 'PRESENT', verificationMethod: 'MANUAL_AUDITED', verificationStatus: 'VERIFIED', verifiedBy: 'test' },
      { sessionId: mixedSession.id, cadetId: cadetBravo.id, status: 'PRESENT', verificationMethod: 'MANUAL_AUDITED', verificationStatus: 'VERIFIED', verifiedBy: 'test' },
    ] });
    await prisma.attendanceNotification.createMany({ data: [
      { sessionId: mixedSession.id, cadetId: cadetAlpha.id, eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000001', messageContent: 'synthetic', idempotencyKey: `it-${runPrefix}-alpha` },
      { sessionId: mixedSession.id, cadetId: cadetBravo.id, eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'WHATSAPP', recipientPhone: '+910000000002', messageContent: 'synthetic', idempotencyKey: `it-${runPrefix}-bravo` },
    ] });
    for (const actor of [seniorActor, platoonSeniorActor]) {
      const ledger = response();
      await getSessionNotificationsLedger({ params: { sessionId: mixedSession.id }, user: actor } as any, ledger as any);
      assert.strictEqual(ledger.statusCode, 200);
      assert.deepStrictEqual(ledger.body.notifications.map((entry: any) => entry.cadetId), [cadetAlpha.id]);
      assert(!JSON.stringify(ledger.body).includes(cadetBravo.id));
    }

    const alphaOnlyLedgerSession = await createSession(adminActor, alpha.name, 'Assigned cross-platoon notification ledger session');
    await prisma.attendanceNotification.createMany({ data: [
      { sessionId: alphaOnlyLedgerSession.id, cadetId: cadetAlphaTwo.id, eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000003', messageContent: 'synthetic', idempotencyKey: `it-${runPrefix}-target-alpha` },
      { sessionId: alphaOnlyLedgerSession.id, cadetId: cadetBravo.id, eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'WHATSAPP', recipientPhone: '+910000000004', messageContent: 'synthetic', idempotencyKey: `it-${runPrefix}-target-bravo` },
    ] });
    const multiScopeLedger = response();
    await getSessionNotificationsLedger({
      params: { sessionId: alphaOnlyLedgerSession.id },
      user: { id: seniorMulti.id, role: 'SENIOR', fullName: seniorMulti.fullName, platoonName: seniorMulti.platoonName },
    } as any, multiScopeLedger as any);
    assert.strictEqual(multiScopeLedger.statusCode, 200);
    assert.deepStrictEqual(
      multiScopeLedger.body.notifications.map((entry: any) => entry.cadetId).sort(),
      [cadetAlphaTwo.id, cadetBravo.id].sort(),
      'Senior can view notification records for each cadet in their current explicit assignment scope',
    );

    // Assignment changes must take effect immediately for already-existing
    // sessions; creator identity is not an authorization substitute.
    const revocationSession = await createSession(adminActor, alpha.name, 'Assignment revocation session');
    for (const actor of [seniorActor, platoonSeniorActor, drillInstructorActor]) {
      const beforeRevocation = response();
      await getSessionEligibleCadets({ params: { sessionId: revocationSession.id }, user: actor } as any, beforeRevocation as any);
      assert.strictEqual(beforeRevocation.statusCode, 200, `${actor.role} has access while its assignment is active`);
    }
    await prisma.seniorAssignment.deleteMany({ where: { seniorId: senior.id, cadetId: cadetAlpha.id } });
    const seniorAfterRevocation = response();
    await getSessionEligibleCadets({ params: { sessionId: revocationSession.id }, user: seniorActor } as any, seniorAfterRevocation as any);
    assert.strictEqual(seniorAfterRevocation.statusCode, 404, 'revoked Senior cadet assignment removes access immediately');

    await prisma.platoonSeniorAssignment.deleteMany({ where: { platoonSeniorId: platoonSenior.id, platoonId: alpha.id } });
    await prisma.user.update({ where: { id: platoonSenior.id }, data: { platoonName: bravo.name } });
    const platoonSeniorAfterRevocation = response();
    await getSessionEligibleCadets({ params: { sessionId: revocationSession.id }, user: platoonSeniorActor } as any, platoonSeniorAfterRevocation as any);
    assert.strictEqual(platoonSeniorAfterRevocation.statusCode, 404, 'revoked Platoon Senior platoon assignment removes access immediately');

    await prisma.drillInstructorAssignment.deleteMany({ where: { drillInstructorId: drillInstructor.id, platoonId: alpha.id } });
    const drillAfterRevocation = response();
    await getSessionEligibleCadets({ params: { sessionId: revocationSession.id }, user: drillInstructorActor } as any, drillAfterRevocation as any);
    assert.strictEqual(drillAfterRevocation.statusCode, 404, 'revoked Drill Instructor platoon assignment removes access immediately');

    console.log('[PASS] PostgreSQL 17 identity verified before writes; attendance create, roster scope, persistence, duplicates, bulk, rollback, audits, fresh counts, and mark/close concurrency verified.');
    console.log('[PASS] Senior and Platoon Senior mixed-roster notification ledgers exclude out-of-scope records.');
    console.log('[PASS] PostgreSQL assignment revocation immediately removes Senior, Platoon Senior, and Drill Instructor session access.');
  } finally {
    (attendanceNotifications as any).triggerPresentAttendanceNotifications = oldPresentNotifications;
    (attendanceNotifications as any).triggerAbsentAttendanceNotifications = oldAbsentNotifications;
    await prisma.$disconnect();
  }
}

run().catch((error: unknown) => {
  // Keep connection/query diagnostics suppressed while making synthetic test
  // assertion failures actionable for local integration runs.
  const assertion = error instanceof assert.AssertionError ? `${error.message}\n${error.stack?.split(/\r?\n/).slice(1, 4).join('\n') || ''}` : '';
  console.error(assertion
    ? `[FAIL] PostgreSQL attendance integration assertion: ${assertion}`
    : '[FAIL] PostgreSQL attendance integration failed. Diagnostic values suppressed.');
  process.exitCode = 1;
});
