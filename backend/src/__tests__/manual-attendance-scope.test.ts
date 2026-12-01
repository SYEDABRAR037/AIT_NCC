import './test-isolation-guard';
import assert from 'assert';
import { prisma } from '../db';
import { endAttendanceSession, getSessionNotificationsLedger } from '../controllers/attendance.controller';

const response = () => ({
  statusCode: 200,
  body: undefined as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const original = {
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    seniorAssignments: prisma.seniorAssignment.findMany,
    platoonAssignments: prisma.platoonSeniorAssignment.findMany,
    drillAssignments: prisma.drillInstructorAssignment.findMany,
    sessionFindFirst: prisma.trainingSession.findFirst,
    sessionFindUnique: prisma.trainingSession.findUnique,
    sessionUpdateMany: prisma.trainingSession.updateMany,
    notificationFindMany: prisma.attendanceNotification.findMany,
    transaction: prisma.$transaction,
  };

  const sessions: Record<string, { id: string; targetPlatoon: string; conductedBy: string; attendanceCadetIds: string[] }> = {
    'session-alpha': { id: 'session-alpha', targetPlatoon: 'Alpha', conductedBy: 'senior-alpha', attendanceCadetIds: ['cadet-alpha'] },
    'session-platoon-owner': { id: 'session-platoon-owner', targetPlatoon: 'Alpha', conductedBy: 'platoon-alpha', attendanceCadetIds: ['cadet-alpha'] },
    'session-unit-history': { id: 'session-unit-history', targetPlatoon: 'Unit Contingent', conductedBy: 'admin', attendanceCadetIds: ['cadet-alpha', 'cadet-bravo'] },
    'session-unit-empty': { id: 'session-unit-empty', targetPlatoon: 'Unit Contingent', conductedBy: 'senior-alpha', attendanceCadetIds: [] },
    'session-owner-outside': { id: 'session-owner-outside', targetPlatoon: 'Charlie', conductedBy: 'senior-alpha', attendanceCadetIds: [] },
  };
  let seniorAssignmentActive = true;
  let platoonAssignmentActive = true;
  let platoonHomeActive = true;
  let drillAssignmentActive = true;
  let lastSessionQuery: any;
  let lastLedgerQuery: any;

  const rows = [
    { id: 'notice-platoon-alpha', sessionId: 'session-platoon-owner', cadetId: 'cadet-alpha', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000005', status: 'SENT', providerMessageId: 'platoon-alpha-provider', failureReason: null, queuedAt: new Date(), sentAt: null, deliveredAt: null, failedAt: null, cadet: { id: 'cadet-alpha', fullName: 'Synthetic Alpha', regimentalNumber: 'TEST-A', platoonName: 'Alpha' } },
    { id: 'notice-alpha', sessionId: 'session-alpha', cadetId: 'cadet-alpha', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000001', status: 'SENT', providerMessageId: 'alpha-provider', failureReason: null, queuedAt: new Date(), sentAt: null, deliveredAt: null, failedAt: null, cadet: { id: 'cadet-alpha', fullName: 'Synthetic Alpha', regimentalNumber: 'TEST-A', platoonName: 'Alpha' } },
    { id: 'notice-bravo', sessionId: 'session-alpha', cadetId: 'cadet-bravo', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'WHATSAPP', recipientPhone: '+910000000002', status: 'FAILED', providerMessageId: 'private-bravo-provider', failureReason: 'private synthetic reason', queuedAt: new Date(), sentAt: null, deliveredAt: null, failedAt: null, cadet: { id: 'cadet-bravo', fullName: 'Synthetic Bravo', regimentalNumber: 'TEST-B', platoonName: 'Bravo' } },
    { id: 'notice-unit-alpha', sessionId: 'session-unit-history', cadetId: 'cadet-alpha', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'SMS', recipientPhone: '+910000000003', status: 'SENT', providerMessageId: 'unit-alpha-provider', failureReason: null, queuedAt: new Date(), sentAt: null, deliveredAt: null, failedAt: null, cadet: { id: 'cadet-alpha', fullName: 'Synthetic Alpha', regimentalNumber: 'TEST-A', platoonName: 'Alpha' } },
    { id: 'notice-unit-bravo', sessionId: 'session-unit-history', cadetId: 'cadet-bravo', eventType: 'ATTENDANCE_MARKED_PRESENT', channel: 'WHATSAPP', recipientPhone: '+910000000004', status: 'FAILED', providerMessageId: 'private-unit-bravo-provider', failureReason: 'private synthetic reason', queuedAt: new Date(), sentAt: null, deliveredAt: null, failedAt: null, cadet: { id: 'cadet-bravo', fullName: 'Synthetic Bravo', regimentalNumber: 'TEST-B', platoonName: 'Bravo' } },
  ];

  const scopeMatches = (session: typeof sessions[string], where: any): boolean => {
    if (where.id && where.id !== session.id) return false;
    if (where.targetPlatoon?.in) return where.targetPlatoon.in.includes(session.targetPlatoon);
    if (!Array.isArray(where.OR)) return true;
    return where.OR.some((condition: any) => {
      const targetMatch = condition.targetPlatoon?.in?.includes(session.targetPlatoon);
      const historicalCadetIds = condition.attendance?.some?.cadetId?.in as string[] | undefined;
      const historyMatch = historicalCadetIds?.some((id) => session.attendanceCadetIds.includes(id));
      return Boolean(targetMatch || historyMatch);
    });
  };

  try {
    (prisma.seniorAssignment as any).findMany = async ({ where }: any) => (seniorAssignmentActive && where.seniorId === 'senior-alpha')
      ? [{ cadetId: 'cadet-alpha' }]
      : [];
    (prisma.platoonSeniorAssignment as any).findMany = async () => platoonAssignmentActive ? [{ platoon: { name: 'Alpha' } }] : [];
    (prisma.drillInstructorAssignment as any).findMany = async () => drillAssignmentActive ? [{ platoon: { name: 'Alpha' } }] : [];
    (prisma.user as any).findUnique = async () => ({ platoonName: platoonHomeActive ? 'Alpha' : null });
    (prisma.user as any).findMany = async ({ where, select }: any) => {
      if (select?.platoonName) {
        return (where.id?.in || []).filter((id: string) => id === 'cadet-alpha' || id === 'cadet-bravo')
          .map((id: string) => ({ platoonName: id === 'cadet-alpha' ? 'Alpha' : 'Bravo' }));
      }
      const names = where.platoonName?.in || [];
      return ['cadet-alpha', 'cadet-bravo']
        .filter((id) => names.includes(id === 'cadet-alpha' ? 'Alpha' : 'Bravo'))
        .map((id) => ({ id }));
    };
    (prisma.trainingSession as any).findFirst = async ({ where }: any) => {
      lastSessionQuery = where;
      const session = sessions[where.id];
      return session && scopeMatches(session, where)
        ? { id: session.id, targetPlatoon: session.targetPlatoon }
        : null;
    };
    (prisma.attendanceNotification as any).findMany = async ({ where }: any) => {
      lastLedgerQuery = where;
      return rows.filter((row) => row.sessionId === where.sessionId
        && (!where.cadetId || where.cadetId.in.includes(row.cadetId))
        && (!where.cadet?.is?.platoonName || row.cadet.platoonName === where.cadet.is.platoonName));
    };

    const platoonResponse = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-platoon-owner' },
      user: { id: 'platoon-alpha', role: 'PLATOON_SENIOR', platoonName: 'Alpha' },
    } as any, platoonResponse as any);
    assert.strictEqual(platoonResponse.statusCode, 200);
    assert.deepStrictEqual(lastLedgerQuery.cadetId.in, ['cadet-alpha']);
    assert.deepStrictEqual(platoonResponse.body.notifications.map((item: any) => item.cadetId), ['cadet-alpha']);
    assert(!JSON.stringify(platoonResponse.body).includes('private-bravo-provider'));
    assert(!lastSessionQuery.OR.some((item: any) => item.conductedBy));
    console.log('[PASS] Platoon Senior session visibility and notification data use current assigned-platoon scope.');

    const seniorResponse = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-alpha' },
      user: { id: 'senior-alpha', role: 'SENIOR', platoonName: 'Alpha' },
    } as any, seniorResponse as any);
    assert.strictEqual(seniorResponse.statusCode, 200);
    assert.deepStrictEqual(lastLedgerQuery.cadetId.in, ['cadet-alpha']);
    assert.deepStrictEqual(lastLedgerQuery.cadet.is, { platoonName: 'Alpha' });
    assert.deepStrictEqual(seniorResponse.body.notifications.map((item: any) => item.cadetId), ['cadet-alpha']);
    assert(!JSON.stringify(seniorResponse.body).includes('private-bravo-provider'));
    console.log('[PASS] Senior session and ledger scope use current assigned-cadet IDs.');

    const unitHistory = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-unit-history' },
      user: { id: 'senior-alpha', role: 'SENIOR', platoonName: 'Alpha' },
    } as any, unitHistory as any);
    assert.strictEqual(unitHistory.statusCode, 200, 'authorized historical attendance permits scoped visibility for Unit Contingent');
    assert.deepStrictEqual(unitHistory.body.notifications.map((item: any) => item.cadetId), ['cadet-alpha']);
    assert(!JSON.stringify(unitHistory.body).includes('private-unit-bravo-provider'));
    assert(lastSessionQuery.OR.some((item: any) => item.attendance?.some?.cadetId?.in?.includes('cadet-alpha')));
    console.log('[PASS] Unit Contingent is visible through current authorized attendance history only; ledger remains cadet-scoped.');

    const platoonUnitHistory = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-unit-history' },
      user: { id: 'platoon-alpha', role: 'PLATOON_SENIOR', platoonName: 'Alpha' },
    } as any, platoonUnitHistory as any);
    assert.strictEqual(platoonUnitHistory.statusCode, 200);
    assert.deepStrictEqual(platoonUnitHistory.body.notifications.map((item: any) => item.cadetId), ['cadet-alpha']);
    assert(!JSON.stringify(platoonUnitHistory.body).includes('private-unit-bravo-provider'));
    console.log('[PASS] Platoon Senior Unit Contingent history is visible only for currently assigned platoon cadets.');

    const drillAssignedSession = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-alpha' },
      user: { id: 'drill-alpha', role: 'DRILL_INSTRUCTOR', platoonName: 'Alpha' },
    } as any, drillAssignedSession as any);
    assert.strictEqual(drillAssignedSession.statusCode, 200, 'Drill Instructor may access a session targeting the currently assigned platoon');
    assert.deepStrictEqual(lastSessionQuery, {
      id: 'session-alpha',
      OR: [
        { targetPlatoon: { in: ['Alpha'] } },
        { targetPlatoon: { in: ['All Cadets', 'Unit Contingent', 'Senior Division', 'Senior Wing'] } },
      ],
    });
    assert.deepStrictEqual(drillAssignedSession.body.notifications.map((item: any) => item.cadetId), ['cadet-alpha']);

    lastLedgerQuery = undefined;
    for (const id of ['session-unit-history', 'session-unit-empty']) {
      const drillDenied = response();
      await getSessionNotificationsLedger({
        params: { sessionId: id },
        user: { id: 'drill-alpha', role: 'DRILL_INSTRUCTOR', platoonName: 'Alpha' },
      } as any, drillDenied as any);
      assert.strictEqual(drillDenied.statusCode, 200, 'assigned Drill Instructor can access the shared unit session in their roster scope');
      assert.deepStrictEqual(drillDenied.body.notifications.map((item: any) => item.cadetId), id === 'session-unit-history' ? ['cadet-alpha'] : []);
      assert(!JSON.stringify(drillDenied.body).includes('private-unit-bravo-provider'));
      lastLedgerQuery = undefined;
    }
    const drillDenied = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-owner-outside' },
      user: { id: 'drill-alpha', role: 'DRILL_INSTRUCTOR', platoonName: 'Alpha' },
    } as any, drillDenied as any);
    assert.strictEqual(drillDenied.statusCode, 404, 'assignment does not reveal a session outside the assigned target or shared unit scope');
    assert.strictEqual(lastLedgerQuery, undefined, 'denied Drill Instructor request must not fetch notification rows');
    lastLedgerQuery = undefined;
    drillAssignmentActive = false;
    const drillRevoked = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-alpha' },
      user: { id: 'drill-alpha', role: 'DRILL_INSTRUCTOR', platoonName: 'Alpha' },
    } as any, drillRevoked as any);
    assert.strictEqual(drillRevoked.statusCode, 404, 'revoked Drill Instructor assignment immediately removes access');
    assert.strictEqual(lastLedgerQuery, undefined);
    console.log('[PASS] Drill Instructor detail access matches assigned-target session-list scope and revocation is immediate.');

    const emptySharedSession = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-unit-empty' },
      user: { id: 'senior-alpha', role: 'SENIOR', platoonName: 'Alpha' },
    } as any, emptySharedSession as any);
    assert.strictEqual(emptySharedSession.statusCode, 200, 'authorized second operator can see a shared unit session before attendance exists');
    assert.deepStrictEqual(emptySharedSession.body.notifications, []);

    lastLedgerQuery = undefined;
    const ownerOutside = response();
      await getSessionNotificationsLedger({
        params: { sessionId: 'session-owner-outside' },
        user: { id: 'senior-alpha', role: 'SENIOR', platoonName: 'Alpha' },
      } as any, ownerOutside as any);
    assert.strictEqual(ownerOutside.statusCode, 404, 'session ownership does not bypass current assignment scope');
    assert.strictEqual(lastLedgerQuery, undefined, 'denied session must not trigger ledger retrieval');
    console.log('[PASS] Session ownership and Unit Contingent target alone do not bypass current assignment scope.');

    const adminResponse = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-owner-outside' },
      user: { id: 'admin', role: 'ADMIN_ANO', platoonName: null },
    } as any, adminResponse as any);
    assert.strictEqual(adminResponse.statusCode, 200, 'ADMIN_ANO retains administrative session access');
    console.log('[PASS] ADMIN_ANO retains authorized administrative access.');

    seniorAssignmentActive = false;
    const seniorRevoked = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-alpha' },
      user: { id: 'senior-alpha', role: 'SENIOR', platoonName: 'Alpha' },
    } as any, seniorRevoked as any);
    assert.strictEqual(seniorRevoked.statusCode, 404, 'revoked Senior assignment immediately removes access despite session ownership');

    platoonAssignmentActive = false;
    platoonHomeActive = false;
    const platoonRevoked = response();
    await getSessionNotificationsLedger({
      params: { sessionId: 'session-platoon-owner' },
      user: { id: 'platoon-alpha', role: 'PLATOON_SENIOR', platoonName: 'Alpha' },
    } as any, platoonRevoked as any);
    assert.strictEqual(platoonRevoked.statusCode, 404, 'revoked Platoon Senior assignment immediately removes access despite session ownership');
    assert(!JSON.stringify(lastSessionQuery).includes('session-platoon-owner'));
    console.log('[PASS] Revoking current Senior or Platoon Senior assignment immediately removes access.');

    const closeResult = response();
    let closeTransactionCalls = 0;
    (prisma.trainingSession as any).findUnique = async () => sessions['session-owner-outside'];
    (prisma.trainingSession as any).updateMany = async () => ({ count: 1 });
    (prisma as any).$transaction = async () => { closeTransactionCalls += 1; throw new Error('must not transact after denied scope'); };
    const deniedOwnerClose = response();
    await endAttendanceSession({
      params: { sessionId: 'session-owner-outside' },
      user: { id: 'senior-alpha', role: 'SENIOR', fullName: 'Synthetic Senior', platoonName: 'Alpha' },
    } as any, deniedOwnerClose as any);
    assert.strictEqual(deniedOwnerClose.statusCode, 404);
    assert.strictEqual(closeTransactionCalls, 0, 'denied owner must not start closure transaction');
    void closeResult;
    console.log('[PASS] Session creator cannot close a session after assignment scope is revoked.');
  } finally {
    (prisma.user as any).findMany = original.userFindMany;
    (prisma.user as any).findUnique = original.userFindUnique;
    (prisma.seniorAssignment as any).findMany = original.seniorAssignments;
    (prisma.platoonSeniorAssignment as any).findMany = original.platoonAssignments;
    (prisma.drillInstructorAssignment as any).findMany = original.drillAssignments;
    (prisma.trainingSession as any).findFirst = original.sessionFindFirst;
    (prisma.trainingSession as any).findUnique = original.sessionFindUnique;
    (prisma.trainingSession as any).updateMany = original.sessionUpdateMany;
    (prisma.attendanceNotification as any).findMany = original.notificationFindMany;
    (prisma as any).$transaction = original.transaction;
  }
}

run().catch((error) => {
  console.error('Manual attendance scope tests failed:', error);
  process.exitCode = 1;
});
