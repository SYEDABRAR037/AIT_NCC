import './test-isolation-guard';
import assert from 'assert';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';
import { prisma } from '../db';
import { getApplicationDetails, getPendingApplications } from '../controllers/review.controller';
import { listUsers } from '../controllers/admin.controller';

const routeSource = readFileSync(resolve(__dirname, '../routes/attendance.routes.ts'), 'utf8');
const reviewSource = readFileSync(resolve(__dirname, '../controllers/review.controller.ts'), 'utf8');

const requiredGatedPaths = [
  "'/sessions/:sessionId/verification-challenge'",
  "'/sessions/:sessionId/verify-face'",
  "'/sessions/:sessionId/eligible-biometrics'",
  "'/biometrics/enroll'",
  "'/biometrics/roster'",
];

for (const path of requiredGatedPaths) {
  const routeStart = routeSource.indexOf(path);
  assert.notStrictEqual(routeStart, -1, `route ${path} exists`);
  const routeEnd = routeSource.indexOf('\n);', routeStart);
  assert.notStrictEqual(routeEnd, -1, `route ${path} has a complete declaration`);
  const declaration = routeSource.slice(routeStart, routeEnd);
  assert.match(declaration, /denyUnclearedBiometricProvider/,
    `route ${path} is denied before its legacy controller`);
}

assert.doesNotMatch(
  routeSource.slice(routeSource.indexOf("'/sessions/:sessionId/mark'"), routeSource.indexOf("'/sessions/:sessionId/mark'") + 350),
  /denyUnclearedBiometricProvider/,
  'manual attendance route remains available through its normal authorization',
);
assert.doesNotMatch(
  routeSource.slice(routeSource.indexOf("router.delete('/biometrics/:cadetId'"), routeSource.indexOf("router.delete('/biometrics/:cadetId'") + 250),
  /denyUnclearedBiometricProvider/,
  'cadet consent revocation remains available',
);

assert.match(reviewSource, /req\.user\.role === 'ADMIN_ANO' && pending\.length > 0/,
  'pending review loads metadata only for ADMIN_ANO');
assert.match(reviewSource, /req\.user\.role === 'ADMIN_ANO'\) \{\s*const biometricTemplate/,
  'application detail loads metadata only for ADMIN_ANO after scope authorization');

const previousFlag = process.env.ENABLE_BIOMETRIC_ATTENDANCE;
const previousProvider = process.env.BIOMETRIC_PROVIDER;
try {
  for (const value of ['true', 'false', '1', '']) {
    process.env.ENABLE_BIOMETRIC_ATTENDANCE = value;
    process.env.BIOMETRIC_PROVIDER = 'mock';
    let nextCalled = false;
    const response: any = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
    };
    denyUnclearedBiometricProvider({} as any, response, (() => { nextCalled = true; }) as any);
    assert.strictEqual(response.statusCode, 503);
    assert.strictEqual((response.body as any).code, 'BIOMETRIC_PROVIDER_NOT_CLEARED');
    assert.strictEqual(nextCalled, false, 'environment settings cannot reach a legacy controller');
  }
} finally {
  if (previousFlag === undefined) delete process.env.ENABLE_BIOMETRIC_ATTENDANCE;
  else process.env.ENABLE_BIOMETRIC_ATTENDANCE = previousFlag;
  if (previousProvider === undefined) delete process.env.BIOMETRIC_PROVIDER;
  else process.env.BIOMETRIC_PROVIDER = previousProvider;
}

console.log('PASS: legacy biometric routes fail closed regardless of feature/provider flags; manual attendance and revocation remain separate.');

async function verifyReviewMetadataAuthorization(): Promise<void> {
  const originals = {
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    userCount: prisma.user.count,
    seniorAssignments: prisma.seniorAssignment.findMany,
    platoonAssignments: prisma.platoonSeniorAssignment.findMany,
    biometricFindMany: prisma.biometricTemplate.findMany,
    biometricFindUnique: prisma.biometricTemplate.findUnique,
  };
  const cadetId = 'synthetic-review-cadet';
  const enrollment = { qualityScore: 0.91, registeredAt: new Date('2026-01-01T00:00:00.000Z') };
  let pendingSelect: any;
  let detailSelect: any;
  let biometricReads = 0;
  const cadet = {
    id: cadetId,
    fullName: 'Synthetic Review Cadet',
    role: 'CADET',
    status: 'UNDER_REVIEW',
    platoonName: 'Alpha',
    applicationReviews: [] as any[],
  };
  const response = () => ({
    statusCode: 200,
    body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; },
  });

  try {
    (prisma.user as any).findMany = async ({ select }: any) => {
      pendingSelect = select;
      return [{ ...cadet }];
    };
    (prisma.user as any).findUnique = async ({ select }: any) => {
      detailSelect = select;
      return { ...cadet };
    };
    (prisma.seniorAssignment as any).findMany = async () => [{ cadetId }];
    (prisma.platoonSeniorAssignment as any).findMany = async () => [{ platoon: { name: 'Alpha' } }];
    (prisma.biometricTemplate as any).findMany = async ({ select }: any) => {
      biometricReads += 1;
      assert.deepEqual(Object.keys(select).sort(), ['cadetId', 'qualityScore', 'registeredAt']);
      return [{ cadetId, ...enrollment }];
    };
    (prisma.biometricTemplate as any).findUnique = async ({ select }: any) => {
      biometricReads += 1;
      assert.deepEqual(Object.keys(select).sort(), ['qualityScore', 'registeredAt']);
      return enrollment;
    };

    for (const role of ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR']) {
      cadet.status = role === 'ADMIN_ANO' ? 'ANO_REVIEW' : 'UNDER_REVIEW';
      cadet.applicationReviews = role === 'ADMIN_ANO'
        ? [
            { stage: 'SENIOR_REVIEW', action: 'FORWARD', createdAt: new Date('2026-12-01T10:00:00Z') },
            { stage: 'PLATOON_SENIOR_REVIEW', action: 'FORWARD', createdAt: new Date('2026-12-01T11:00:00Z') },
          ]
        : role === 'PLATOON_SENIOR'
          ? [{ stage: 'SENIOR_REVIEW', action: 'FORWARD', createdAt: new Date('2026-12-01T10:00:00Z') }]
          : [];
      const user = { id: `synthetic-${role.toLowerCase()}`, fullName: 'Synthetic Reviewer', role, platoonName: 'Alpha' };
      const pendingResponse = response();
      await getPendingApplications({ user } as any, pendingResponse as any);
      assert.equal(pendingResponse.statusCode, 200);
      assert.equal(Boolean(pendingSelect.biometricTemplate), false, 'user list query never loads biometric metadata implicitly');
      assert.equal(Boolean(pendingResponse.body.applications[0].biometricTemplate), role === 'ADMIN_ANO');

      const detailResponse = response();
      await getApplicationDetails({ user, params: { cadetId } } as any, detailResponse as any);
      assert.equal(detailResponse.statusCode, 200);
      assert.equal(Boolean(detailSelect.biometricTemplate), false, 'detail query never loads biometric metadata before authorization');
      assert.equal(Boolean(detailResponse.body.cadet.biometricTemplate), role === 'ADMIN_ANO');
      if (role === 'ADMIN_ANO') {
        assert.equal(pendingResponse.body.applications[0].biometricTemplate.qualityScore, enrollment.qualityScore);
        assert.equal(detailResponse.body.cadet.biometricTemplate.registeredAt, enrollment.registeredAt);
      }
    }
    assert.equal(biometricReads, 2, 'only the two ADMIN_ANO controller requests query enrollment metadata');

    let directoryQueryCount = 0;
    let directoryWhere: any;
    (prisma.user as any).findMany = async ({ where }: any) => { directoryQueryCount += 1; directoryWhere = where; return []; };
    (prisma.user as any).count = async () => 0;
    const directoryResponse = response();
    await listUsers({ user: { id: 'synthetic-senior', role: 'SENIOR' }, query: { faceEnrolled: 'true' } } as any, directoryResponse as any);
    assert.equal(directoryResponse.statusCode, 403, 'non-admin direct controller calls cannot use the enrollment filter');
    assert.equal(directoryQueryCount, 0, 'non-admin enrollment filter is rejected before querying user records');

    const adminDirectoryResponse = response();
    await listUsers({ user: { id: 'synthetic-admin', role: 'ADMIN_ANO' }, query: { faceEnrolled: 'true' } } as any, adminDirectoryResponse as any);
    assert.equal(adminDirectoryResponse.statusCode, 200, 'ADMIN_ANO retains the approved directory filter');
    assert.deepEqual(directoryWhere.biometricTemplate, { isNot: null });
    console.log('PASS: only ADMIN_ANO receives biometric enrollment metadata from approval/review controller paths.');
  } finally {
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.user as any).count = originals.userCount;
    (prisma.seniorAssignment as any).findMany = originals.seniorAssignments;
    (prisma.platoonSeniorAssignment as any).findMany = originals.platoonAssignments;
    (prisma.biometricTemplate as any).findMany = originals.biometricFindMany;
    (prisma.biometricTemplate as any).findUnique = originals.biometricFindUnique;
  }
}

void verifyReviewMetadataAuthorization().catch((error) => {
  console.error('Review biometric metadata authorization test failed:', error);
  process.exitCode = 1;
});
