import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { getApplicationDetails, getPendingApplications, processReviewAction } from '../controllers/review.controller';
import { STAGING_OFFICER_TEST_CONSTANTS, STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS } from '../services/syntheticTestAuthPolicy';

const createResponse = () => ({
  statusCode: 200,
  body: null as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
});

const initialApplications: any[] = [
  {
    id: 'cadet-wing', role: 'CADET', status: 'UNDER_REVIEW', requestedPlatoonName: 'Senior Wing', platoonName: '',
    fullName: 'Synthetic Wing Applicant', regimentalNumber: 'TEST-WING', collegeRollNumber: 'TEST-WING-ROLL',
    email: 'wing-applicant@ncc.local.test', applicationReviews: [],
  },
  {
    id: 'cadet-division', role: 'CADET', status: 'RETURNED', requestedPlatoonName: 'Senior Division', platoonName: '',
    fullName: 'Synthetic Division Applicant', regimentalNumber: 'TEST-DIVISION', collegeRollNumber: 'TEST-DIVISION-ROLL',
    email: 'division-applicant@ncc.local.test', applicationReviews: [],
  },
];

const officialSenior = {
  id: 'official-senior', fullName: 'Authorized Senior', email: 'officer@ait.test', role: 'SENIOR', status: 'ACTIVE',
  regimentalNumber: 'OFFICIAL-SENIOR', collegeRollNumber: 'OFFICIAL-SENIOR-ROLL', platoonName: 'Unrelated Platoon',
};
const officialPlatoonSenior = {
  id: 'official-platoon-senior', fullName: 'Authorized Platoon Senior', email: 'ps@ait.test', role: 'PLATOON_SENIOR', status: 'ACTIVE',
  regimentalNumber: 'OFFICIAL-PS', collegeRollNumber: 'OFFICIAL-PS-ROLL', platoonName: 'Another Platoon',
};
const officialAdmin = {
  id: 'official-admin', fullName: 'Authorized Admin', email: 'admin@ait.test', role: 'ADMIN_ANO', status: 'ACTIVE',
  regimentalNumber: 'OFFICIAL-ADMIN', collegeRollNumber: 'OFFICIAL-ADMIN-ROLL', platoonName: '',
};

const syntheticReviewers = [
  {
    id: 'fixture-senior', fullName: STAGING_OFFICER_TEST_CONSTANTS.seniorFullName,
    email: STAGING_OFFICER_TEST_CONSTANTS.seniorEmail, role: 'SENIOR', status: 'ACTIVE',
    regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorRegimentalNumber,
    collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber,
    platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
    enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
  },
  {
    id: 'fixture-platoon-senior', fullName: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorFullName,
    email: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorEmail, role: 'PLATOON_SENIOR', status: 'ACTIVE',
    regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername,
    collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorCollegeRollNumber,
    platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
    enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
  },
  {
    id: 'fixture-admin', fullName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.fullName,
    email: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email, role: 'ADMIN_ANO', status: 'ACTIVE',
    regimentalNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.regimentalNumber,
    collegeRollNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber,
    platoonName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName,
    enrollmentDetails: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.enrollmentDetails,
  },
];

async function run(): Promise<void> {
  const originals = {
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    userUpdateMany: prisma.user.updateMany,
    userUpdate: prisma.user.update,
    seniorFindMany: prisma.seniorAssignment.findMany,
    platoonSeniorFindMany: prisma.platoonSeniorAssignment.findMany,
    transaction: prisma.$transaction,
    reviewCreate: prisma.reviewRecord.create,
    auditCreate: prisma.auditLog.create,
    timelineCreate: prisma.timelineEvent.create,
    biometricFindMany: prisma.biometricTemplate.findMany,
    biometricFindUnique: prisma.biometricTemplate.findUnique,
  };

  const records = new Map(initialApplications.map((application) => [application.id, structuredClone(application)]));
  const queueQueries: any[] = [];
  const updatedCadetData: any[] = [];
  let databaseWrites = 0;
  let transactionCalls = 0;
  let simulateConcurrentForwardFor: string | null = null;

  const isInWhere = (application: any, where: any) => {
    if (where.role && application.role !== where.role) return false;
    if (typeof where.status === 'string') return application.status === where.status;
    return where.status?.in?.includes(application.status) ?? false;
  };

  const makeTx = () => ({
    user: {
      findUnique: async ({ where }: any) => records.get(where.id) || null,
      updateMany: async ({ where, data }: any) => {
        databaseWrites++;
        const record = records.get(where.id);
        if (!record || record.status !== where.status) return { count: 0 };
        if (simulateConcurrentForwardFor === where.id) {
          simulateConcurrentForwardFor = null;
          record.status = data.status;
          return { count: 0 };
        }
        record.status = data.status;
        return { count: 1 };
      },
      update: async ({ where, data }: any) => {
        databaseWrites++;
        const record = records.get(where.id)!;
        Object.assign(record, data);
        updatedCadetData.push({ id: where.id, ...data });
        return { ...record };
      },
    },
    platoon: { findUnique: async ({ where }: any) => where.name === 'Alpha' ? { name: 'Alpha' } : null },
    seniorAssignment: { upsert: async () => { databaseWrites++; return {}; } },
    reviewRecord: { create: async ({ data }: any) => { databaseWrites++; return { id: `review-${databaseWrites}`, ...data, reviewer: { fullName: 'Authorized reviewer', role: 'SENIOR' } }; } },
    auditLog: { create: async () => { databaseWrites++; return {}; } },
    timelineEvent: { create: async () => { databaseWrites++; return {}; } },
  });

  try {
    (prisma.user as any).findMany = async ({ where }: any) => {
      queueQueries.push(where);
      return [...records.values()].filter((application) => isInWhere(application, where)).map((application) => structuredClone(application));
    };
    (prisma.user as any).findUnique = async ({ where }: any) => records.get(where.id) || null;
    (prisma.user as any).updateMany = async () => { throw new Error('Review controller must use atomic transaction updates.'); };
    (prisma.user as any).update = async () => { throw new Error('Review controller must use transactional user updates.'); };
    (prisma.seniorAssignment as any).findMany = async () => { throw new Error('Initial review must not query SeniorAssignment.'); };
    (prisma.platoonSeniorAssignment as any).findMany = async () => { throw new Error('Initial review must not query PlatoonSeniorAssignment.'); };
    (prisma as any).$transaction = async (callback: any) => { transactionCalls++; return callback(makeTx()); };
    (prisma.reviewRecord as any).create = async () => { throw new Error('Review record must be written through transaction.'); };
    (prisma.auditLog as any).create = async () => { throw new Error('Audit record must be written through transaction.'); };
    (prisma.timelineEvent as any).create = async () => { throw new Error('Timeline event must be written through transaction.'); };
    (prisma.biometricTemplate as any).findMany = async () => [];
    (prisma.biometricTemplate as any).findUnique = async () => null;

    // Both official reviewer roles receive the same status-only queue, containing
    // both wing/division preferences despite unrelated profiles and no assignments.
    const seniorQueueResponse = createResponse();
    await getPendingApplications({ user: officialSenior } as any, seniorQueueResponse as any);
    const platoonSeniorQueueResponse = createResponse();
    await getPendingApplications({ user: officialPlatoonSenior } as any, platoonSeniorQueueResponse as any);
    assert.equal(seniorQueueResponse.statusCode, 200);
    assert.equal(platoonSeniorQueueResponse.statusCode, 200);
    assert.deepEqual(queueQueries[0], { role: 'CADET', status: { in: ['UNDER_REVIEW', 'HOLD', 'RETURNED'] } });
    assert.deepEqual(queueQueries[1], queueQueries[0], 'Both initial roles query precisely the same pending set.');
    assert.deepEqual(seniorQueueResponse.body.applications.map((app: any) => app.requestedPlatoonName).sort(), ['Senior Division', 'Senior Wing']);
    assert.deepEqual(platoonSeniorQueueResponse.body.applications.map((app: any) => app.id).sort(), ['cadet-division', 'cadet-wing']);

    // Both roles may inspect either category without assignment records.
    for (const reviewer of [officialSenior, officialPlatoonSenior]) {
      for (const applicant of records.values()) {
        const detailResponse = createResponse();
        await getApplicationDetails({ user: reviewer, params: { cadetId: applicant.id } } as any, detailResponse as any);
        assert.equal(detailResponse.statusCode, 200);
        assert.equal(detailResponse.body.cadet.id, applicant.id);
      }
    }

    // Either role can forward; the status compare-and-set lets only the first
    // reviewer win, after which the application leaves both initial queues.
    for (const [cadetId, firstReviewer, secondReviewer] of [
      ['cadet-wing', officialSenior, officialPlatoonSenior],
      ['cadet-division', officialPlatoonSenior, officialSenior],
    ] as const) {
      const forwardResponse = createResponse();
      await processReviewAction({ params: { cadetId }, body: { action: 'FORWARD' }, user: firstReviewer } as any, forwardResponse as any);
      assert.equal(forwardResponse.statusCode, 200);
      assert.equal(records.get(cadetId)?.status, 'ANO_REVIEW');

      const retryResponse = createResponse();
      await processReviewAction({ params: { cadetId }, body: { action: 'FORWARD' }, user: secondReviewer } as any, retryResponse as any);
      assert.equal(retryResponse.statusCode, 409, 'A second initial reviewer cannot forward an already-forwarded record.');

      const seniorAfterForward = createResponse();
      await getPendingApplications({ user: officialSenior } as any, seniorAfterForward as any);
      const platoonAfterForward = createResponse();
      await getPendingApplications({ user: officialPlatoonSenior } as any, platoonAfterForward as any);
      assert.equal(seniorAfterForward.body.applications.some((app: any) => app.id === cadetId), false);
      assert.equal(platoonAfterForward.body.applications.some((app: any) => app.id === cadetId), false);
    }

    const adminQueueResponse = createResponse();
    await getPendingApplications({ user: officialAdmin } as any, adminQueueResponse as any);
    assert.deepEqual(queueQueries.at(-1), { role: 'CADET', status: 'ANO_REVIEW' });
    assert.deepEqual(adminQueueResponse.body.applications.map((app: any) => app.id).sort(), ['cadet-division', 'cadet-wing']);
    const adminDetailsResponse = createResponse();
    await getApplicationDetails({ user: officialAdmin, params: { cadetId: 'cadet-wing' } } as any, adminDetailsResponse as any);
    assert.equal(adminDetailsResponse.statusCode, 200, 'Admin/ANO can inspect forwarded applications.');
    const initialDetailsAfterForward = createResponse();
    await getApplicationDetails({ user: officialSenior, params: { cadetId: 'cadet-wing' } } as any, initialDetailsAfterForward as any);
    assert.equal(initialDetailsAfterForward.statusCode, 403, 'Forwarded applications are outside the initial-review stage.');

    // Only Admin/ANO can activate, and official platoon assignment happens with
    // that final decision. Initial reviewers cannot use a final-decision action.
    const forbiddenInitialDecision = createResponse();
    await processReviewAction({ params: { cadetId: 'cadet-wing' }, body: { action: 'REJECT', remarks: 'not allowed at initial stage' }, user: officialSenior } as any, forbiddenInitialDecision as any);
    assert.equal(forbiddenInitialDecision.statusCode, 400);

    const adminActionResponse = createResponse();
    await processReviewAction({ params: { cadetId: 'cadet-wing' }, body: { action: 'APPROVE', platoonName: 'Alpha' }, user: officialAdmin } as any, adminActionResponse as any);
    assert.equal(adminActionResponse.statusCode, 200);
    assert.equal(records.get('cadet-wing')?.status, 'ACTIVE');
    assert.equal(records.get('cadet-wing')?.platoonName, 'Alpha');
    assert.ok(updatedCadetData.some(({ id, platoonName, status }) => id === 'cadet-wing' && platoonName === 'Alpha' && status === 'ACTIVE'));

    const raceApplicant = {
      id: 'cadet-race', role: 'CADET', status: 'UNDER_REVIEW', requestedPlatoonName: 'Unrelated Platoon', platoonName: '',
      fullName: 'Synthetic Concurrent Applicant', regimentalNumber: 'TEST-RACE', collegeRollNumber: 'TEST-RACE-ROLL',
      email: 'race-applicant@ncc.local.test', applicationReviews: [],
    };
    records.set(raceApplicant.id, raceApplicant);
    simulateConcurrentForwardFor = raceApplicant.id;
    const concurrentResponse = createResponse();
    await processReviewAction({ params: { cadetId: raceApplicant.id }, body: { action: 'FORWARD' }, user: officialSenior } as any, concurrentResponse as any);
    assert.equal(concurrentResponse.statusCode, 409, 'A status compare-and-set conflict rejects a concurrent second forward.');
    assert.equal(records.get(raceApplicant.id)?.status, 'ANO_REVIEW', 'The simulated first reviewer remains the sole successful transition.');
    assert.equal(updatedCadetData.some(({ id }) => id === raceApplicant.id), false, 'The losing reviewer writes no application update.');

    // The protected staging fixtures cannot list, inspect, or act on real
    // applications, even though official accounts now share the queue.
    for (const syntheticReviewer of syntheticReviewers) {
      const queryCountBefore = queueQueries.length;
      const listResponse = createResponse();
      await getPendingApplications({ user: syntheticReviewer } as any, listResponse as any);
      assert.equal(listResponse.statusCode, 403);
      assert.equal(queueQueries.length, queryCountBefore, 'Synthetic reviewers are rejected before any applicant query.');

      const detailsResponse = createResponse();
      await getApplicationDetails({ user: syntheticReviewer, params: { cadetId: 'cadet-division' } } as any, detailsResponse as any);
      assert.equal(detailsResponse.statusCode, 403);

      const priorTransactions = transactionCalls;
      const actionResponse = createResponse();
      await processReviewAction({ params: { cadetId: 'cadet-division' }, body: { action: 'FORWARD' }, user: syntheticReviewer } as any, actionResponse as any);
      assert.equal(actionResponse.statusCode, 403);
      assert.equal(transactionCalls, priorTransactions, 'Synthetic reviewer actions are rejected before opening a transaction.');
    }

    const unauthorizedResponse = createResponse();
    await getPendingApplications({ user: { ...officialSenior, role: 'DRILL_INSTRUCTOR' } } as any, unauthorizedResponse as any);
    assert.equal(unauthorizedResponse.statusCode, 403);
    assert.equal(databaseWrites > 0, true);
    assert.equal(updatedCadetData.some(({ id, status, platoonName }) => id === 'cadet-division' && (status === 'ACTIVE' || platoonName)), false, 'No other applicant was activated or officially assigned.');

    console.log('Registration review routing tests passed: shared wing/division queue, stage-scoped details, atomic forward, Admin-only activation, and synthetic-account isolation.');
  } finally {
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.user as any).updateMany = originals.userUpdateMany;
    (prisma.user as any).update = originals.userUpdate;
    (prisma.seniorAssignment as any).findMany = originals.seniorFindMany;
    (prisma.platoonSeniorAssignment as any).findMany = originals.platoonSeniorFindMany;
    (prisma as any).$transaction = originals.transaction;
    (prisma.reviewRecord as any).create = originals.reviewCreate;
    (prisma.auditLog as any).create = originals.auditCreate;
    (prisma.timelineEvent as any).create = originals.timelineCreate;
    (prisma.biometricTemplate as any).findMany = originals.biometricFindMany;
    (prisma.biometricTemplate as any).findUnique = originals.biometricFindUnique;
  }
}

run().catch((error) => {
  console.error('Registration review routing tests failed:', error?.message || 'unknown failure');
  process.exitCode = 1;
});
