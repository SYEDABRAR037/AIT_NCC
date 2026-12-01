import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { isLoginAccountStatusEligible } from '../services/loginEligibility';

const Module = require('module');
const users = new Map<string, any>();
const challenges = new Map<string, any>();
const deliveredCodes = new Map<string, string[]>();
let sessionCreates = 0;
let auditCreates = 0;
let smsDeliveryCalls = 0;

const makeUser = (id: string, role: string, status: string | undefined) => ({
  id,
  fullName: `Synthetic ${id}`,
  regimentalNumber: `TEST-${id}`,
  collegeRollNumber: `TEST-ROLL-${id}`,
  email: `${id.toLowerCase()}@example.test`,
  phone: '+919876543210',
  year: 'TEST',
  branch: 'TEST',
  platoonName: 'TEST',
  role,
  status,
  profilePhotoUrl: null,
  passwordHash: bcrypt.hashSync('Synthetic-Only-Password-2026!', 4),
  emailVerified: true,
  mobileVerified: true,
});

const fakePrisma: any = {
  user: {
    findFirst: async ({ where }: any) => [...users.values()].find((user) => (where.OR || []).some((clause: any) =>
      (clause.email?.equals && user.email.toLowerCase() === clause.email.equals.toLowerCase()) ||
      (clause.regimentalNumber?.equals && user.regimentalNumber.toLowerCase() === clause.regimentalNumber.equals.toLowerCase()) ||
      (clause.collegeRollNumber?.equals && user.collegeRollNumber.toLowerCase() === clause.collegeRollNumber.equals.toLowerCase())
    )) || null,
    findUnique: async ({ where }: any) => users.get(where.id) || null,
  },
  otpChallenge: {
    count: async () => 0,
    create: async ({ data }: any) => {
      const challenge = { ...data, createdAt: new Date(), attemptCount: 0, consumedAt: null, verifiedAt: null };
      challenges.set(challenge.id, challenge);
      return { ...challenge };
    },
    findUnique: async ({ where }: any) => {
      const challenge = challenges.get(where.id);
      return challenge ? { ...challenge, user: users.get(challenge.userId) || null } : null;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const challenge of challenges.values()) {
        if (where.id && challenge.id !== where.id) continue;
        if (where.userId && challenge.userId !== where.userId) continue;
        if (where.purpose && challenge.purpose !== where.purpose) continue;
        if (where.consumedAt === null && challenge.consumedAt !== null) continue;
        if (where.otpHash && challenge.otpHash !== where.otpHash) continue;
        if (where.expiresAt?.gt && challenge.expiresAt <= where.expiresAt.gt) continue;
        if (where.attemptCount?.lt !== undefined && challenge.attemptCount >= where.attemptCount.lt) continue;
        if (Object.prototype.hasOwnProperty.call(data, 'otpHash')) challenge.otpHash = data.otpHash;
        if (data.consumedAt) challenge.consumedAt = data.consumedAt;
        if (data.attemptCount?.increment) challenge.attemptCount += data.attemptCount.increment;
        count += 1;
      }
      return { count };
    },
  },
  authSession: {
    create: async ({ data }: any) => {
      sessionCreates += 1;
      return { id: `synthetic-session-${sessionCreates}`, revokedAt: null, createdAt: new Date(), ...data };
    },
    findFirst: async ({ where }: any) => ({ id: where.id, userId: where.userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null }),
  },
  auditLog: { create: async () => { auditCreates += 1; return {}; } },
  $transaction: async (operation: any) => typeof operation === 'function'
    ? operation({ otpChallenge: fakePrisma.otpChallenge, authSession: fakePrisma.authSession, auditLog: fakePrisma.auditLog })
    : Promise.all(operation),
};

const originalLoad = Module._load;
Module._load = function (request: string, parent: any, isMain: boolean) {
  if ((request === '../db' || request === './db') && parent?.filename.includes('/src/')) return { prisma: fakePrisma };
  if (request === '../services/mail.service' && parent?.filename.includes('otpAuth.controller')) {
    return { sendOtpEmail: async ({ recipientEmail, otp }: any) => {
      const codes = deliveredCodes.get(recipientEmail) || [];
      codes.push(otp);
      deliveredCodes.set(recipientEmail, codes);
      return { success: true };
    } };
  }
  if (request === '../services/attendanceNotification.service' && parent?.filename.includes('/src/controllers/')) {
      return { normalizePhoneNumber: (value: string) => ({ isValid: true, normalized: value }), sendOtpSmsWithResult: async () => { smsDeliveryCalls += 1; return { success: true }; } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { login } = require('../controllers/auth.controller') as typeof import('../controllers/auth.controller');
const { verifyLoginOtp, hashOtp } = require('../controllers/otpAuth.controller') as typeof import('../controllers/otpAuth.controller');
const { authenticateToken } = require('../middleware/auth.middleware') as typeof import('../middleware/auth.middleware');
Module._load = originalLoad;

const makeResponse = () => ({
  statusCode: 200,
  body: undefined as any,
  cookies: {} as Record<string, any>,
  headers: {} as Record<string, string>,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
  setHeader(name: string, value: string) { this.headers[name] = value; },
  cookie(name: string, value: string, options: any) { this.cookies[name] = { value, options }; },
});

const exactRenderStaging = {
  NODE_ENV: 'production',
  RENDER: 'true',
  RENDER_SERVICE_ID: 'srv-dc2j1eec6qcc73f6i8t0',
  RENDER_SERVICE_NAME: 'ait-ncc-backend-staging',
  RENDER_GIT_BRANCH: 'ncc-backend-staging',
  RENDER_EXTERNAL_URL: 'https://ait-ncc-backend-staging.onrender.com',
  IS_PULL_REQUEST: 'false',
};

async function run() {
  process.env.JWT_SECRET = 'synthetic-jwt-secret-used-only-by-this-test-2026';
  process.env.OTP_SECRET = 'synthetic-otp-secret-used-only-by-this-test-2026';
  delete process.env.OTP_TRANSITION_CUTOFF;
  Object.assign(process.env, exactRenderStaging, {
    NODE_ENV: 'production',
  });

  const fixtures = [
    ['077a5d47-2427-405b-aa0d-a18c579c1ff8', 'ADMIN_ANO', 'ACTIVE'],
    ['074f4e83-63c6-4fff-89b0-45b9e0653bfa', 'PLATOON_SENIOR', 'ACTIVE'],
    ['11379478-63b5-43ae-9936-37ab6d3453d0', 'SENIOR', 'APPROVED'],
    ['synthetic-drill-instructor', 'DRILL_INSTRUCTOR', 'ACTIVE'],
    ['synthetic-cadet', 'CADET', 'ACTIVE'],
  ] as const;
  for (const [id, role, status] of fixtures) users.set(id, makeUser(id, role, status));

  for (const [index, [id, role]] of fixtures.entries()) {
    const user = users.get(id);
    const res = makeResponse();
    await login({
      body: { identifier: user.regimentalNumber, password: 'Synthetic-Only-Password-2026!' },
      ip: `otp-mandatory-role-${index}`,
      headers: {},
    } as any, res as any);
    assert.strictEqual(res.statusCode, 200, `${role} password should be accepted before OTP challenge`);
    assert.strictEqual(res.body.otpRequired, true, `${role} must always require OTP`);
    assert.ok(res.body.challengeId);
    assert.strictEqual(challenges.get(res.body.challengeId).destination, user.email, `${role} login OTP must target registered email`);
    assert.ok(deliveredCodes.get(user.email)?.length, `${role} login OTP must be delivered by email`);
    assert.strictEqual(res.body.token, undefined, `${role} must not receive an auth token before OTP`);
    assert.strictEqual(Object.keys(res.cookies).length, 0, 'No auth cookie is issued before OTP');
  }
  assert.strictEqual(sessionCreates, 0, 'Password validation alone must not create an authenticated session');
  assert.strictEqual(smsDeliveryCalls, 0, 'No supported login role may receive an SMS login challenge');
  console.log('[PASS] All five supported roles require email OTP in the exact staging environment; SMS is never used');

  for (const mode of ['test', 'development', 'production']) {
    process.env.NODE_ENV = mode;
    const user = users.get(fixtures[0][0]);
    const res = makeResponse();
    await login({ body: { identifier: user.regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: `otp-mode-${mode}`, headers: {} } as any, res as any);
    assert.strictEqual(res.body.otpRequired, true, `OTP is required in ${mode}`);
    assert.strictEqual(res.body.token, undefined);
  }
  console.log('[PASS] Development, test, and production environment settings cannot enable an OTP bypass');

  const allowedStatusChecks: Array<[string, string | undefined, boolean]> = [
    ['ADMIN_ANO', 'ACTIVE', true], ['ADMIN_ANO', 'APPROVED', true],
    ['PLATOON_SENIOR', 'ACTIVE', true], ['SENIOR', 'APPROVED', true],
    ['DRILL_INSTRUCTOR', 'ACTIVE', true], ['CADET', 'ACTIVE', true],
    ['CADET', 'APPROVED', false], ['CADET', 'UNDER_REVIEW', true], ['CADET', 'ANO_REVIEW', true],
    ['CADET', 'RETURNED', true], ['CADET', 'REJECTED', true], ['ADMIN_ANO', undefined, false],
    ['SENIOR', 'INACTIVE', false], ['ADMIN_ANO', 'REJECTED', false],
    ['PLATOON_SENIOR', 'SUSPENDED', false], ['UNKNOWN_ROLE', 'ACTIVE', false],
  ];
  for (const [role, status, expected] of allowedStatusChecks) {
    assert.strictEqual(isLoginAccountStatusEligible(role, status), expected, `${role}/${String(status)} eligibility`);
  }
  for (const [index, status] of [undefined, 'INACTIVE', 'REJECTED', 'SUSPENDED', 'UNRECOGNIZED'].entries()) {
    const id = `status-test-${index}`;
    users.set(id, makeUser(id, 'ADMIN_ANO', status));
    const res = makeResponse();
    await login({ body: { identifier: users.get(id).regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: `status-block-${index}`, headers: {} } as any, res as any);
    assert.strictEqual(res.statusCode, 403, `Account status ${String(status)} must not pass login`);
    assert.strictEqual(res.body.otpRequired, undefined);
  }
  console.log('[PASS] Missing, inactive, rejected, suspended, unknown status and unsupported role fail closed');

  const admin = users.get(fixtures[0][0]);
  const adminLogin = makeResponse();
  await login({ body: { identifier: admin.regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: 'otp-verify-admin', headers: {} } as any, adminLogin as any);
  const adminCode = deliveredCodes.get(admin.email)!.at(-1)!;
  const adminChallenge = challenges.get(adminLogin.body.challengeId);
  assert.notStrictEqual(hashOtp(`${adminChallenge.id}-other`, adminCode, process.env.OTP_SECRET!), adminChallenge.otpHash.slice(3));
  assert.strictEqual(hashOtp(adminChallenge.id, adminCode, process.env.OTP_SECRET!), adminChallenge.otpHash.slice(3));
  const wrongCode = adminCode === '000000' ? '000001' : '000000';
  const wrongOtpRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: adminChallenge.id, otp: wrongCode }, ip: 'otp-invalid-code' } as any, wrongOtpRes as any);
  assert.strictEqual(wrongOtpRes.statusCode, 400);
  assert.strictEqual(challenges.get(adminChallenge.id).attemptCount, 1);
  assert.strictEqual(sessionCreates, 0);

  const successfulOtpRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: adminChallenge.id, otp: adminCode }, ip: 'otp-success' } as any, successfulOtpRes as any);
  assert.strictEqual(successfulOtpRes.statusCode, 200);
  assert.strictEqual(successfulOtpRes.body.success, true);
  assert.ok(successfulOtpRes.body.token);
  assert.strictEqual(sessionCreates, 1, 'Session is created only after correct OTP');
  const replayRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: adminChallenge.id, otp: adminCode }, ip: 'otp-replay' } as any, replayRes as any);
  assert.strictEqual(replayRes.statusCode, 400, 'A consumed OTP cannot be replayed');
  assert.strictEqual(sessionCreates, 1);

  const senior = users.get(fixtures[2][0]);
  const seniorLogin = makeResponse();
  await login({ body: { identifier: senior.regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: 'otp-expiry-senior', headers: {} } as any, seniorLogin as any);
  const seniorChallenge = challenges.get(seniorLogin.body.challengeId);
  seniorChallenge.expiresAt = new Date(Date.now() - 1_000);
  const expiredRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: seniorChallenge.id, otp: deliveredCodes.get(senior.email)!.at(-1) }, ip: 'otp-expired' } as any, expiredRes as any);
  assert.strictEqual(expiredRes.statusCode, 400);
  assert.strictEqual(sessionCreates, 1, 'Expired OTP cannot create a session');

  const cadet = users.get(fixtures[4][0]);
  const cadetLogin = makeResponse();
  await login({ body: { identifier: cadet.regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: 'otp-attempt-limit', headers: {} } as any, cadetLogin as any);
  const cadetChallenge = challenges.get(cadetLogin.body.challengeId);
  cadetChallenge.attemptCount = 5;
  const limitedRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: cadetChallenge.id, otp: deliveredCodes.get(cadet.email)!.at(-1) }, ip: 'otp-attempt-limit-verify' } as any, limitedRes as any);
  assert.strictEqual(limitedRes.statusCode, 429);
  assert.strictEqual(sessionCreates, 1, 'Attempt-limited OTP cannot create a session');
  console.log('[PASS] OTP invalidity, expiry, replay, attempt limits, and post-verification session creation');

  const applicant = makeUser('pending-applicant', 'CADET', 'UNDER_REVIEW');
  users.set(applicant.id, applicant);
  const applicantLogin = makeResponse();
  await login({ body: { identifier: applicant.regimentalNumber, password: 'Synthetic-Only-Password-2026!' }, ip: 'otp-pending-applicant', headers: {} } as any, applicantLogin as any);
  assert.strictEqual(applicantLogin.body.otpRequired, true, 'Pending applicant status requires the normal email OTP');
  const applicantChallenge = challenges.get(applicantLogin.body.challengeId);
  const applicantCode = deliveredCodes.get(applicant.email)!.at(-1)!;
  const applicantStatusRes = makeResponse();
  await verifyLoginOtp({ body: { challengeId: applicantChallenge.id, otp: applicantCode }, ip: 'otp-pending-status' } as any, applicantStatusRes as any);
  assert.strictEqual(applicantStatusRes.statusCode, 200);
  assert.strictEqual(applicantStatusRes.body.applicationStatusOnly, true);
  assert.strictEqual(applicantStatusRes.body.applicationStatus.status, 'UNDER_REVIEW');
  assert.strictEqual(applicantStatusRes.body.token, undefined, 'Pending status view never issues a token');
  assert.strictEqual(sessionCreates, 1, 'Pending status view never creates an authenticated session');
  assert.strictEqual(challenges.get(applicantChallenge.id).consumedAt instanceof Date, true, 'Status OTP is single-use');
  console.log('[PASS] Pending applicants can view their own status after email OTP without an app session or token');

  const missingStatusId = 'status-policy-missing';
  users.set(missingStatusId, makeUser(missingStatusId, 'ADMIN_ANO', undefined));
  const statusToken = jwt.sign({ userId: missingStatusId, sid: 'synthetic-active-session' }, process.env.JWT_SECRET!);
  const middlewareRes = makeResponse();
  let nextCalled = false;
  await authenticateToken({ headers: { authorization: `Bearer ${statusToken}` }, cookies: {} } as any, middlewareRes as any, () => { nextCalled = true; });
  assert.strictEqual(middlewareRes.statusCode, 403);
  assert.strictEqual(nextCalled, false, 'A user with no account status cannot access authenticated routes');
  console.log('[PASS] Session middleware rejects accounts with missing or ineligible status');

  const wrongPasswordRes = makeResponse();
  await login({
    body: { identifier: admin.regimentalNumber, password: 'Wrong-Password-Only-Test!' },
    ip: 'otp-wrong-password', headers: {},
  } as any, wrongPasswordRes as any);
  assert.strictEqual(wrongPasswordRes.statusCode, 401);
  assert.strictEqual(wrongPasswordRes.body.otpRequired, undefined);
  const missingPasswordRes = makeResponse();
  await login({ body: { identifier: admin.regimentalNumber }, ip: 'otp-missing-password', headers: {} } as any, missingPasswordRes as any);
  assert.strictEqual(missingPasswordRes.statusCode, 400);
  assert.strictEqual(sessionCreates, 1);
  console.log('[PASS] Wrong and missing passwords are rejected before any OTP challenge');

  for (const controller of ['auth.controller.ts', 'otpAuth.controller.ts', 'recovery.controller.ts']) {
    const source = readFileSync(resolve(__dirname, '../controllers', controller), 'utf8');
    for (const line of source.split('\n').filter((candidate) => /console\.(?:error|warn|log)\s*\(/.test(candidate))) {
      assert.doesNotMatch(line, /,\s*(?:error|err|tokenErr)\s*\)?\s*;?\s*$/i, `${controller} must not log raw caught errors`);
      assert.doesNotMatch(line, /error\?\.message\s*\|\|\s*error/i, `${controller} must not log raw error messages`);
    }
  }
  console.log('[PASS] Authentication and recovery failure logs do not include raw exception objects');

  assert.ok(auditCreates >= 1, 'Failed authentication attempts retain audit recording');
  delete process.env.JWT_SECRET;
  delete process.env.OTP_SECRET;
  console.log('All auth OTP enforcement tests passed.');
}

run().catch((error) => {
  console.error('[FAIL] Auth OTP enforcement tests:', error?.message || 'assertion failed');
  process.exitCode = 1;
});
