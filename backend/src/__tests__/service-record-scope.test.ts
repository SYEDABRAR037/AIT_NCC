import './test-isolation-guard';
import assert from 'assert';
import { prisma } from '../db';
import { getCadetServiceRecord } from '../controllers/serviceRecord.controller';

async function run(): Promise<void> {
  const originalUserFindUnique = prisma.user.findUnique;
  const originalAssignmentsFindMany = prisma.drillInstructorAssignment.findMany;
  const originalSeniorAssignmentFindFirst = prisma.seniorAssignment.findFirst;
  const originalPlatoonAssignmentsFindMany = prisma.platoonSeniorAssignment.findMany;
  const originalDataReaders = {
    attendanceFindMany: prisma.trainingAttendance.findMany,
    attendanceGroupBy: prisma.trainingAttendance.groupBy,
    campParticipants: prisma.campParticipant.findMany,
    duties: prisma.duty.findMany,
    certificates: prisma.certificate.findMany,
    leaves: prisma.leave.findMany,
    reviews: prisma.reviewRecord.findMany,
    ranks: prisma.rankHistory.findMany,
    biometric: prisma.biometricTemplate.findUnique,
    timeline: prisma.timelineEvent.findMany,
    audit: prisma.auditLog.findMany,
  };

  try {
    (prisma.user as any).findUnique = async () => ({ platoonName: 'Bravo' });
    (prisma.drillInstructorAssignment as any).findMany = async () => [
      { platoon: { name: 'Alpha' } },
    ];

    const response: any = {
      statusCode: 200,
      body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
    };

    await getCadetServiceRecord({
      params: { cadetId: 'synthetic-cadet-bravo' },
      user: { id: 'synthetic-di-alpha', role: 'DRILL_INSTRUCTOR' },
    } as any, response);

    assert.strictEqual(response.statusCode, 403);
    assert.match(response.body.message, /outside your authorized drill instructor scope/);
    console.log('[PASS] Drill Instructor cannot read a cadet service record outside assigned platoons.');

    const cadet = {
      id: 'synthetic-cadet-alpha', fullName: 'Synthetic Cadet', status: 'ACTIVE',
      createdAt: new Date('2026-01-01T00:00:00.000Z'), platoonName: 'Alpha',
    };
    (prisma.user as any).findUnique = async ({ select }: any) => select?.fullName
      ? cadet
      : { platoonName: 'Alpha' };
    (prisma.trainingAttendance as any).findMany = async () => [];
    (prisma.trainingAttendance as any).groupBy = async () => [];
    (prisma.campParticipant as any).findMany = async () => [];
    (prisma.duty as any).findMany = async () => [];
    (prisma.certificate as any).findMany = async () => [];
    (prisma.leave as any).findMany = async () => [];
    (prisma.reviewRecord as any).findMany = async () => [];
    (prisma.rankHistory as any).findMany = async () => [];
    (prisma.biometricTemplate as any).findUnique = async () => null;
    (prisma.timelineEvent as any).findMany = async () => [];
    (prisma.auditLog as any).findMany = async () => [];

    const assignedResponse: any = {
      statusCode: 200,
      body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
    };
    await getCadetServiceRecord({
      params: { cadetId: 'synthetic-cadet-alpha' },
      user: { id: 'synthetic-di-alpha', role: 'DRILL_INSTRUCTOR' },
    } as any, assignedResponse);
    assert.strictEqual(assignedResponse.statusCode, 200);
    assert.strictEqual(assignedResponse.body.serviceRecord.currentInformation.id, 'synthetic-cadet-alpha');
    console.log('[PASS] Drill Instructor can read a cadet service record in an assigned platoon.');

    const biometricMetadata = { qualityScore: 0.91, registeredAt: new Date('2026-01-01T00:00:00.000Z') };
    let biometricReads = 0;
    (prisma.user as any).findUnique = async ({ select }: any) => select?.fullName
      ? cadet
      : { platoonName: 'Alpha' };
    (prisma.seniorAssignment as any).findFirst = async () => ({ cadetId: cadet.id });
    (prisma.platoonSeniorAssignment as any).findMany = async () => [{ platoon: { name: 'Alpha' } }];
    (prisma.biometricTemplate as any).findUnique = async () => { biometricReads += 1; return biometricMetadata; };

    const administratorResponse: any = { statusCode: 200, body: undefined, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; } };
    await getCadetServiceRecord({ params: { cadetId: cadet.id }, user: { id: 'synthetic-admin', role: 'ADMIN_ANO' } } as any, administratorResponse);
    assert.strictEqual(administratorResponse.statusCode, 200);
    assert.strictEqual(administratorResponse.body.serviceRecord.currentInformation.faceEnrollment.qualityScore, biometricMetadata.qualityScore);
    assert.strictEqual(administratorResponse.body.serviceRecord.currentInformation.faceEnrolled, true);
    assert.strictEqual(biometricReads, 1, 'ADMIN_ANO may read the enrollment summary');

    for (const role of ['PLATOON_SENIOR', 'SENIOR', 'DRILL_INSTRUCTOR', 'CADET']) {
      const beforeRead: number = biometricReads;
      const response: any = { statusCode: 200, body: undefined, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; } };
      const userId = role === 'CADET' ? cadet.id : `synthetic-${role.toLowerCase()}`;
      await getCadetServiceRecord({
        params: { cadetId: role === 'CADET' ? 'me' : cadet.id },
        user: { id: userId, role, platoonName: 'Alpha' },
      } as any, response);
      assert.strictEqual(response.statusCode, 200, `${role} retains existing service-record access`);
      const currentInformation = response.body.serviceRecord.currentInformation;
      assert.strictEqual('faceEnrollment' in currentInformation, false, `${role} receives no enrollment object`);
      assert.strictEqual('faceEnrolled' in currentInformation, false, `${role} receives no enrollment-presence flag`);
      assert.strictEqual(biometricReads, beforeRead, `${role} does not trigger a biometric metadata query`);
    }
    console.log('[PASS] Service-record enrollment metadata is available only to ADMIN_ANO; other roles retain their existing records without biometric fields.');
  } finally {
    (prisma.user as any).findUnique = originalUserFindUnique;
    (prisma.drillInstructorAssignment as any).findMany = originalAssignmentsFindMany;
    (prisma.seniorAssignment as any).findFirst = originalSeniorAssignmentFindFirst;
    (prisma.platoonSeniorAssignment as any).findMany = originalPlatoonAssignmentsFindMany;
    (prisma.trainingAttendance as any).findMany = originalDataReaders.attendanceFindMany;
    (prisma.trainingAttendance as any).groupBy = originalDataReaders.attendanceGroupBy;
    (prisma.campParticipant as any).findMany = originalDataReaders.campParticipants;
    (prisma.duty as any).findMany = originalDataReaders.duties;
    (prisma.certificate as any).findMany = originalDataReaders.certificates;
    (prisma.leave as any).findMany = originalDataReaders.leaves;
    (prisma.reviewRecord as any).findMany = originalDataReaders.reviews;
    (prisma.rankHistory as any).findMany = originalDataReaders.ranks;
    (prisma.biometricTemplate as any).findUnique = originalDataReaders.biometric;
    (prisma.timelineEvent as any).findMany = originalDataReaders.timeline;
    (prisma.auditLog as any).findMany = originalDataReaders.audit;
  }
}

run().catch((error) => {
  console.error('Service record scope test failed:', error);
  process.exitCode = 1;
});
