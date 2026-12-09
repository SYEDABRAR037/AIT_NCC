import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { getPendingApplications, processReviewAction } from '../controllers/review.controller';

const createResponse = () => ({
  statusCode: 200,
  body: null as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
});

async function run(): Promise<void> {
  const originals = {
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    seniorFindMany: prisma.seniorAssignment.findMany,
    platoonSeniorFindMany: prisma.platoonSeniorAssignment.findMany,
    transaction: prisma.$transaction,
  };
  const capturedWhere: any[] = [];

  try {
    (prisma.seniorAssignment as any).findMany = async () => [];
    (prisma.platoonSeniorAssignment as any).findMany = async () => [{ platoon: { name: 'Alpha' } }];
    (prisma.user as any).findUnique = async ({ where }: any) => where.id === 'senior-1' ? { platoonName: 'Alpha' } : null;
    (prisma.user as any).findMany = async ({ where }: any) => { capturedWhere.push(where); return []; };

    const seniorResponse = createResponse();
    await getPendingApplications({ user: { id: 'senior-1', role: 'SENIOR' } } as any, seniorResponse as any);
    assert.equal(seniorResponse.statusCode, 200);
    assert.deepEqual(capturedWhere.at(-1).OR, [{ requestedPlatoonName: 'Alpha' }], 'A matching Senior gets initial requests without a pre-existing assignment.');

    const platoonSeniorResponse = createResponse();
    await getPendingApplications({ user: { id: 'platoon-senior-1', role: 'PLATOON_SENIOR', platoonName: 'Other' } } as any, platoonSeniorResponse as any);
    assert.equal(platoonSeniorResponse.statusCode, 200);
    assert.deepEqual(capturedWhere.at(-1).OR, [
      { requestedPlatoonName: { in: ['Alpha'] } },
      { requestedPlatoonName: null, platoonName: { in: ['Alpha'] } },
    ]);

    const adminResponse = createResponse();
    await getPendingApplications({ user: { id: 'admin-1', role: 'ADMIN_ANO' } } as any, adminResponse as any);
    assert.equal(capturedWhere.at(-1).status, 'ANO_REVIEW');

    const syntheticCadet: any = {
      id: 'fixture-cadet-id', role: 'CADET', status: 'UNDER_REVIEW', requestedPlatoonName: 'Alpha',
      platoonName: '', applicationReviews: [], fullName: 'Synthetic Cadet', regimentalNumber: 'TEST-CAD',
      collegeRollNumber: 'TEST-ROLL', email: 'test-cadet@ncc.local.test',
    };
    let transitionedStatus: string | undefined;
    let finalUserUpdate: any;
    const baseTx = {
      user: {
        findUnique: async ({ where }: any) => where.id === 'fixture-cadet-id' ? syntheticCadet : { id: 'senior-1', role: 'SENIOR', status: 'ACTIVE', platoonName: 'Alpha' },
        updateMany: async ({ data }: any) => { transitionedStatus = data.status; return { count: 1 }; },
        update: async ({ data }: any) => { finalUserUpdate = data; return { ...syntheticCadet, ...data, team: null }; },
      },
      seniorAssignment: { findMany: async () => [], upsert: async () => ({}) },
      platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Alpha' } }] },
      platoon: { findUnique: async ({ where }: any) => ({ name: where.name }) },
      reviewRecord: { create: async ({ data }: any) => ({ ...data, reviewer: { fullName: 'Synthetic Reviewer', role: 'SENIOR' } }) },
      auditLog: { create: async () => ({}) },
      timelineEvent: { create: async () => ({}) },
    };
    (prisma as any).$transaction = async (callback: any) => callback(baseTx);
    const seniorActionResponse = createResponse();
    await processReviewAction({ params: { cadetId: 'fixture-cadet-id' }, body: { action: 'APPROVE' }, user: { id: 'senior-1', fullName: 'Synthetic Reviewer', email: 'senior@ncc.local.test', role: 'SENIOR' } } as any, seniorActionResponse as any);
    assert.equal(seniorActionResponse.statusCode, 200);
    assert.equal(transitionedStatus, 'ANO_REVIEW', 'Senior approval advances the application to Admin/ANO review.');
    assert.equal(finalUserUpdate.platoonName, undefined, 'Senior endorsement does not assign an official platoon.');

    const platoonSeniorActionResponse = createResponse();
    await processReviewAction({ params: { cadetId: 'fixture-cadet-id' }, body: { action: 'APPROVE' }, user: { id: 'platoon-senior-1', fullName: 'Synthetic Platoon Senior', email: 'platoon-senior@ncc.local.test', role: 'PLATOON_SENIOR' } } as any, platoonSeniorActionResponse as any);
    assert.equal(platoonSeniorActionResponse.statusCode, 200);
    assert.equal(transitionedStatus, 'ANO_REVIEW', 'An assigned Platoon Senior can independently advance a matching initial application.');

    syntheticCadet.status = 'ANO_REVIEW';
    syntheticCadet.applicationReviews = [{ stage: 'SENIOR_REVIEW', reviewerId: 'senior-1', reviewer: { role: 'SENIOR' } }];
    const adminActionResponse = createResponse();
    await processReviewAction({ params: { cadetId: 'fixture-cadet-id' }, body: { action: 'APPROVE', platoonName: 'Alpha' }, user: { id: 'admin-1', fullName: 'Synthetic Admin', email: 'admin@ncc.local.test', role: 'ADMIN_ANO' } } as any, adminActionResponse as any);
    assert.equal(adminActionResponse.statusCode, 200);
    assert.equal(transitionedStatus, 'ACTIVE', 'Final Admin/ANO approval activates the cadet.');
    assert.equal(finalUserUpdate.platoonName, 'Alpha', 'Only final Admin/ANO approval assigns the official platoon.');

    console.log('Registration review routing controller tests passed.');
  } finally {
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.seniorAssignment as any).findMany = originals.seniorFindMany;
    (prisma.platoonSeniorAssignment as any).findMany = originals.platoonSeniorFindMany;
    (prisma as any).$transaction = originals.transaction;
  }
}

run().catch((error) => {
  console.error('Registration review routing tests failed:', error?.message || 'unknown failure');
  process.exitCode = 1;
});
