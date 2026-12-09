import './test-isolation-guard';
import assert from 'assert';
import { prisma } from '../db';
import { register } from '../controllers/auth.controller';

const createResponse = () => ({
  statusCode: 200,
  body: null as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
  setHeader() { return this; },
});

const createRequest = (overrides: Record<string, unknown> = {}) => ({
  body: {
    fullName: 'Synthetic Registration Fixture',
    regimentalNumber: 'TEST-OPT-BIO-001',
    collegeRollNumber: 'TEST-ROLL-001',
    email: 'optional-bio-001@aitpune.test',
    phone: '9876543210',
    platoon: 'Senior Division',
    password: 'Synthetic-Only-Password-482!',
    emailChallengeId: 'email-proof-fixture',
    ...overrides,
  },
} as any);

async function run() {
  const originals = {
    findChallenge: prisma.otpChallenge.findUnique,
    findPlatoon: prisma.platoon.findUnique,
    updateChallenges: prisma.otpChallenge.updateMany,
    userFindFirst: prisma.user.findFirst,
    userCreate: prisma.user.create,
    transaction: prisma.$transaction,
  };
  let userCreateCalls = 0;
  let lastCreatedUserData: any = null;
  const consumedProofIds: string[] = [];
  let templateCreateCalls = 0;
  let duplicateMode = false;
  const now = new Date();
  const proofs: Record<string, any> = {
    'email-proof-fixture': { id: 'email-proof-fixture', purpose: 'REGISTRATION_EMAIL', destination: 'optional-bio-001@aitpune.test', verifiedAt: now, proofExpiresAt: new Date(now.getTime() + 60_000), consumedAt: null },
    'wing-email-proof-fixture': { id: 'wing-email-proof-fixture', purpose: 'REGISTRATION_EMAIL', destination: 'optional-bio-wing@aitpune.test', verifiedAt: now, proofExpiresAt: new Date(now.getTime() + 60_000), consumedAt: null },
    'unverified-email-proof': { id: 'unverified-email-proof', purpose: 'REGISTRATION_EMAIL', destination: 'optional-bio-001@aitpune.test', verifiedAt: null, proofExpiresAt: null, consumedAt: null },
  };

  try {
    (prisma.otpChallenge as any).findUnique = async ({ where }: any) => proofs[where.id];
    (prisma.platoon as any).findUnique = async ({ where }: any) => ['Senior Division', 'Senior Wing'].includes(where.name) ? { name: where.name } : null;
    (prisma.user as any).findFirst = async () => duplicateMode ? { id: 'synthetic-existing-account' } : null;
    (prisma as any).$transaction = async (callback: any) => callback({
      otpChallenge: { updateMany: async ({ where }: any) => {
        consumedProofIds.push(where.id);
        return { count: 1 };
      } },
      user: { create: async ({ data }: any) => {
        userCreateCalls++;
        lastCreatedUserData = data;
        return { id: `synthetic-user-${userCreateCalls}`, fullName: data.fullName, status: data.status, profilePhotoUrl: data.profilePhotoUrl };
      } },
      biometricTemplate: { create: async () => { templateCreateCalls++; throw new Error('Registration must not create a biometric template'); } },
    });

    // No descriptor, quality score, or consent field.
    const absentResponse = createResponse();
    await register(createRequest({ mobileChallengeId: undefined }) as any, absentResponse as any);
    assert.strictEqual(absentResponse.statusCode, 201);
    assert.strictEqual(absentResponse.body.success, true);
    assert.strictEqual(absentResponse.body.status, 'UNDER_REVIEW');
    assert.strictEqual(absentResponse.body.biometricEnrolled, false);
    assert.strictEqual(lastCreatedUserData.mobileVerified, false, 'A valid mobile is stored without mobile OTP verification.');
    assert.strictEqual(lastCreatedUserData.emailVerified, true);
    assert.strictEqual(lastCreatedUserData.role, 'CADET');
    assert.strictEqual(lastCreatedUserData.status, 'UNDER_REVIEW');
    assert.strictEqual(lastCreatedUserData.platoonName, '', 'Public registration does not assign an official platoon.');
    assert.strictEqual(lastCreatedUserData.requestedPlatoonName, 'Senior Division');
    assert.deepStrictEqual(consumedProofIds, ['email-proof-fixture'], 'Only the verified email proof is consumed.');

    const wingResponse = createResponse();
    await register(createRequest({
      fullName: 'Synthetic Wing Registration Fixture',
      regimentalNumber: 'TEST-OPT-BIO-WING',
      collegeRollNumber: 'TEST-ROLL-WING',
      email: 'optional-bio-wing@aitpune.test',
      platoon: 'Senior Wing',
      emailChallengeId: 'wing-email-proof-fixture',
    }) as any, wingResponse as any);
    assert.strictEqual(wingResponse.statusCode, 201);
    assert.strictEqual(lastCreatedUserData.status, 'UNDER_REVIEW');
    assert.strictEqual(lastCreatedUserData.platoonName, '', 'Senior Wing remains an applicant preference, not an official assignment.');
    assert.strictEqual(lastCreatedUserData.requestedPlatoonName, 'Senior Wing');
    assert.deepStrictEqual(consumedProofIds, ['email-proof-fixture', 'wing-email-proof-fixture']);

    // Explicit refusal is also valid. Legacy biometric fields are ignored and never persisted.
    const refusedResponse = createResponse();
    await register(createRequest({
      regimentalNumber: 'TEST-OPT-BIO-002',
      collegeRollNumber: 'TEST-ROLL-002',
      biometricConsent: false,
      faceDescriptor: new Array(128).fill(0.25),
      qualityScore: 0.99,
    }) as any, refusedResponse as any);
    assert.strictEqual(refusedResponse.statusCode, 201);
    assert.strictEqual(refusedResponse.body.success, true);
    assert.strictEqual(refusedResponse.body.biometricEnrolled, false);
    assert.strictEqual(userCreateCalls, 3);
    assert.strictEqual(templateCreateCalls, 0);

    // Existing required-field and password-policy checks remain enforced.
    const missingFieldResponse = createResponse();
    await register(createRequest({ email: '' }) as any, missingFieldResponse as any);
    assert.strictEqual(missingFieldResponse.statusCode, 400);
    const missingMobileResponse = createResponse();
    await register(createRequest({ phone: '' }) as any, missingMobileResponse as any);
    assert.strictEqual(missingMobileResponse.statusCode, 400, 'A mobile number remains mandatory.');
    const invalidMobileResponse = createResponse();
    await register(createRequest({ phone: 'not-a-mobile-number' }) as any, invalidMobileResponse as any);
    assert.strictEqual(invalidMobileResponse.statusCode, 400, 'An invalid mobile number is rejected.');

    const weakPasswordResponse = createResponse();
    await register(createRequest({ password: 'weak' }) as any, weakPasswordResponse as any);
    assert.strictEqual(weakPasswordResponse.statusCode, 400);

    const invalidProofResponse = createResponse();
    await register(createRequest({ emailChallengeId: 'unverified-email-proof' }) as any, invalidProofResponse as any);
    assert.strictEqual(invalidProofResponse.statusCode, 400);
    assert.strictEqual(invalidProofResponse.body.message, 'Email verification is required before submitting the application.');
    assert.strictEqual(userCreateCalls, 3);

    const invalidPlatoonResponse = createResponse();
    await register(createRequest({ regimentalNumber: 'TEST-OPT-BIO-003', collegeRollNumber: 'TEST-ROLL-003', platoon: 'Unconfigured Platoon' }) as any, invalidPlatoonResponse as any);
    assert.strictEqual(invalidPlatoonResponse.statusCode, 400);
    assert.strictEqual(invalidPlatoonResponse.body.field, 'requestedPlatoonName');
    assert.strictEqual(userCreateCalls, 3, 'An unknown platoon cannot create an application.');

    duplicateMode = true;
    const duplicateResponse = createResponse();
    await register(createRequest() as any, duplicateResponse as any);
    assert.strictEqual(duplicateResponse.statusCode, 409);
    assert.strictEqual(userCreateCalls, 3);

    console.log('[PASS] Registration succeeds without biometric fields and does not create biometric templates');
    console.log('[PASS] Registration succeeds when biometric consent is false');
    console.log('[PASS] Valid mobile with verified email succeeds without mobile OTP and stores mobileVerified=false');
    console.log('[PASS] Missing or invalid mobile number is rejected');
    console.log('[PASS] Unverified email proof is rejected');
    console.log('[PASS] Existing required-field, password, OTP proof, and duplicate-account validations remain enforced');
  } finally {
    (prisma.otpChallenge as any).findUnique = originals.findChallenge;
    (prisma.platoon as any).findUnique = originals.findPlatoon;
    (prisma.otpChallenge as any).updateMany = originals.updateChallenges;
    (prisma.user as any).findFirst = originals.userFindFirst;
    (prisma.user as any).create = originals.userCreate;
    (prisma as any).$transaction = originals.transaction;
  }
}

run().catch((error) => {
  console.error('[FAIL] Optional registration tests:', error?.message || error);
  process.exitCode = 1;
});
