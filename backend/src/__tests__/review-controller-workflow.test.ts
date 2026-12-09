import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { getApplicationDetails, getPendingApplications, processReviewAction } from '../controllers/review.controller';

const response = () => ({ statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } });

async function run(): Promise<void> {
  const originalTransaction = (prisma as any).$transaction;
  const state: any = {
    id: 'synthetic-test-cadet-id', fullName: 'TEST Cadet', role: 'CADET', status: 'UNDER_REVIEW',
    email: 'test-cadet@example.test', emailVerified: true, requestedPlatoonName: 'Alpha', platoonName: '',
    regimentalNumber: 'TEST-CADET-001', collegeRollNumber: 'TEST-ROLL-001', phone: '0000000000',
    year: 'FE', branch: 'TEST', team: null,
  };
  const reviews: any[] = [];
  const notifications: any[] = [];
  let transactionCalls = 0;
  const tx: any = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: any[]) =>
      strings.join('?').includes('"public"."Platoon"') ? [{ name: values[0] }] : [],
    user: {
      findUnique: async ({ where }: any) => where.id === state.id
        ? { ...state, applicationReviews: [...reviews].reverse() }
        : { id: where.id, platoonName: 'Alpha' },
      updateMany: async ({ where, data }: any) => {
        if (state.id !== where.id || state.status !== where.status) return { count: 0 };
        state.status = data.status;
        return { count: 1 };
      },
      update: async ({ data }: any) => {
        Object.assign(state, data);
        return { ...state };
      },
    },
    seniorAssignment: { findMany: async () => [] },
    platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Alpha' } }] },
    reviewRecord: { create: async ({ data }: any) => {
      const record = { ...data, id: `review-${reviews.length + 1}`, createdAt: new Date(Date.now() + reviews.length * 1000), reviewer: { fullName: data.reviewerId, role: data.stage === 'SENIOR_REVIEW' ? 'SENIOR' : data.stage === 'PLATOON_SENIOR_REVIEW' ? 'PLATOON_SENIOR' : 'ADMIN_ANO' } };
      reviews.push(record);
      return record;
    } },
    auditLog: { create: async () => ({}) },
    timelineEvent: { create: async () => ({}) },
    notification: { createMany: async ({ data, skipDuplicates }: any) => {
      assert.equal(skipDuplicates, true);
      for (const item of data) if (!notifications.some((existing) => existing.eventKey === item.eventKey)) notifications.push(item);
      return { count: data.length };
    } },
  };

  try {
    (prisma as any).$transaction = async (callback: any) => {
      transactionCalls++;
      return callback(tx);
    };

    const unauthorizedQueue = response();
    await getPendingApplications({ user: { id: 'cadet-actor', role: 'CADET' } } as any, unauthorizedQueue as any);
    assert.equal(unauthorizedQueue.statusCode, 403, 'Cadets cannot query the staff application queue.');
    const unauthorizedDetails = response();
    await getApplicationDetails({ params: { cadetId: state.id }, user: { id: 'cadet-actor', role: 'CADET' } } as any, unauthorizedDetails as any);
    assert.equal(unauthorizedDetails.statusCode, 403, 'Cadets are denied before application details are read.');

    const seniorRejectResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'REJECT', remarks: 'Not endorsed.' }, user: { id: 'senior-1', role: 'SENIOR', fullName: 'Senior', email: 'senior@ait.test', platoonName: 'Alpha' } } as any, seniorRejectResponse as any);
    assert.equal(seniorRejectResponse.statusCode, 403, 'Initial reviewers cannot make a final rejection decision.');
    assert.equal(transactionCalls, 0);

    const seniorResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'FORWARD', remarks: 'Senior review complete.' }, user: { id: 'senior-1', role: 'SENIOR', fullName: 'Senior', email: 'senior@ait.test', platoonName: 'Alpha' } } as any, seniorResponse as any);
    assert.equal(seniorResponse.statusCode, 200);
    assert.equal(state.status, 'UNDER_REVIEW', 'Senior endorsement leaves the application at the intermediate stage.');
    assert.equal(reviews[0].stage, 'SENIOR_REVIEW');

    const reviewsBeforePrematureAdmin = reviews.length;
    const notificationsBeforePrematureAdmin = notifications.length;
    const prematureAdminResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'APPROVE', remarks: 'Premature final approval.', platoonName: 'Bravo' }, user: { id: 'ano-admin-1', role: 'ADMIN_ANO', fullName: 'ANO', email: 'ano@ait.test', platoonName: 'Alpha' } } as any, prematureAdminResponse as any);
    assert.equal(prematureAdminResponse.statusCode, 409, 'Admin final approval waits until Platoon Senior review completes.');
    assert.equal(state.status, 'UNDER_REVIEW', 'Premature final approval does not change the cadet status.');
    assert.equal(reviews.length, reviewsBeforePrematureAdmin, 'Premature final approval does not create a review record.');
    assert.equal(notifications.length, notificationsBeforePrematureAdmin, 'Premature final approval does not create a notification.');

    const duplicateSeniorResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'FORWARD', remarks: 'Duplicate.' }, user: { id: 'senior-2', role: 'SENIOR', fullName: 'Second Senior', email: 'senior2@ait.test', platoonName: 'Alpha' } } as any, duplicateSeniorResponse as any);
    assert.equal(duplicateSeniorResponse.statusCode, 409, 'A second Senior cannot forward the same review stage.');
    assert.equal(reviews.length, 1);

    const platoonResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'FORWARD', remarks: 'Platoon endorsement complete.' }, user: { id: 'platoon-senior-1', role: 'PLATOON_SENIOR', fullName: 'Platoon Senior', email: 'ps@ait.test', platoonName: 'Alpha' } } as any, platoonResponse as any);
    assert.equal(platoonResponse.statusCode, 200);
    assert.equal(state.status, 'ANO_REVIEW');
    assert.equal(reviews[1].stage, 'PLATOON_SENIOR_REVIEW');

    const adminResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'APPROVE', remarks: 'Sanction approved.', platoonName: 'Bravo' }, user: { id: 'ano-admin-1', role: 'ADMIN_ANO', fullName: 'ANO', email: 'ano@ait.test', platoonName: 'Alpha' } } as any, adminResponse as any);
    assert.equal(adminResponse.statusCode, 200);
    assert.equal(state.status, 'ACTIVE');
    assert.equal(state.role, 'CADET');
    assert.equal(state.platoonName, 'Bravo', 'Final approval persists the selected official platoon.');
    assert.equal(reviews[2].stage, 'ANO_FINAL_APPROVAL');
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].eventKey, `cadet-registration-approved:${state.id}:${reviews[2].id}`);

    const duplicateAdminResponse = response();
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'APPROVE', remarks: 'Duplicate sanction.', platoonName: 'Bravo' }, user: { id: 'ano-admin-1', role: 'ADMIN_ANO', fullName: 'ANO', email: 'ano@ait.test', platoonName: 'Alpha' } } as any, duplicateAdminResponse as any);
    assert.equal(duplicateAdminResponse.statusCode, 409);
    assert.equal(reviews.length, 3);
    assert.equal(notifications.length, 1, 'Unique event key prevents a duplicate in-app notification.');

    const beforeSyntheticCheck = transactionCalls;
    const syntheticPendingResponse = response();
    await getPendingApplications({ user: { id: 'test-senior', role: 'SENIOR', fullName: 'TEST Phase 4.4 Officer Senior', regimentalNumber: 'senior.test', collegeRollNumber: 'TEST-P44O-ROLL-SEN-0001', email: 'senior.test@ncc.local.test', status: 'ACTIVE', platoonName: 'TEST-PHASE44-OFFICERS' } } as any, syntheticPendingResponse as any);
    assert.equal(syntheticPendingResponse.statusCode, 403);
    assert.equal(transactionCalls, beforeSyntheticCheck, 'Synthetic reviewers are denied before any transaction or application read.');

    const noRemarksResponse = response();
    state.status = 'UNDER_REVIEW';
    await processReviewAction({ params: { cadetId: state.id }, body: { action: 'FORWARD', remarks: '  ' }, user: { id: 'senior-1', role: 'SENIOR', fullName: 'Senior', email: 'senior@ait.test', platoonName: 'Alpha' } } as any, noRemarksResponse as any);
    assert.equal(noRemarksResponse.statusCode, 400);

    console.log('[PASS] Senior → Platoon Senior → Admin final approval uses atomic stage checks and persists ACTIVE status/official platoon.');
    console.log('[PASS] Duplicate and synthetic-account review actions are rejected; approval notification is created once.');
    console.log('[PASS] Review remarks are mandatory.');
  } finally {
    (prisma as any).$transaction = originalTransaction;
  }
}

run().catch((error) => { console.error('[FAIL] Review controller workflow tests:', error instanceof Error ? error.message : 'unknown assertion'); process.exitCode = 1; });
