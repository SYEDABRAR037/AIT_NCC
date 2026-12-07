import assert from 'assert';

// Mock persistence and both delivery adapters before importing the controller.
const Module = require('module');
const challenges = new Map<string, any>();
let sequence = 0;
let smsResult = false;
let smsFailure: 'NOT_CONFIGURED' | 'PROVIDER_REJECTED' = 'PROVIDER_REJECTED';
let emailResult = true;
let deliveredEmailOtp = '';
let recentChallengeCount = 0;
const deliveryCalls: string[] = [];
const knownUsers = new Map<string, any>();
const fakePrisma: any = {
  otpChallenge: {
    create: async ({ data }: any) => {
      const challenge = { ...data, createdAt: new Date(), lastSentAt: new Date(), sendCount: 1, attemptCount: 0, consumedAt: null, verifiedAt: null, proofExpiresAt: null };
      challenges.set(challenge.id, challenge);
      return challenge;
    },
    findUnique: async ({ where }: any) => {
      const challenge = challenges.get(where.id);
      return challenge ? { ...challenge, user: knownUsers.get(challenge.userId) || null } : null;
    },
    delete: async ({ where }: any) => { challenges.delete(where.id); return {}; },
    deleteMany: async () => ({ count: 0 }),
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const challenge of challenges.values()) {
        if (where.userId && challenge.userId !== where.userId) continue;
        if (where.destination && challenge.destination !== where.destination) continue;
        if (where.purpose && challenge.purpose !== where.purpose) continue;
        if (where.consumedAt === null && challenge.consumedAt !== null) continue;
        if (where.id && challenge.id !== where.id) continue;
        if (where.otpHash && challenge.otpHash !== where.otpHash) continue;
        if (data.consumedAt) challenge.consumedAt = data.consumedAt;
        if (Object.prototype.hasOwnProperty.call(data, 'otpHash')) challenge.otpHash = data.otpHash;
        if (data.verifiedAt) challenge.verifiedAt = data.verifiedAt;
        if (data.proofExpiresAt) challenge.proofExpiresAt = data.proofExpiresAt;
        if (data.attemptCount?.increment) challenge.attemptCount += data.attemptCount.increment;
        if (data.sendCount?.increment) challenge.sendCount += data.sendCount.increment;
        if (data.expiresAt) challenge.expiresAt = data.expiresAt;
        if (data.lastSentAt) challenge.lastSentAt = data.lastSentAt;
        count += 1;
      }
      return { count };
    },
    count: async () => recentChallengeCount,
  },
  user: {
    findFirst: async () => null,
    findUnique: async ({ where }: any) => knownUsers.get(where.id) || null,
  },
};
const originalLoad = Module._load;
Module._load = function (request: string, parent: any, isMain: boolean) {
  if (request === '../db' && parent?.filename.includes('otpAuth.controller')) return { prisma: fakePrisma };
  if (request === '../services/attendanceNotification.service' && parent?.filename.includes('otpAuth.controller')) {
    return {
      normalizePhoneNumber: (phone: string) => ({ isValid: true, normalized: phone }),
      sendOtpSmsWithResult: async () => { deliveryCalls.push('mobile'); return smsResult ? { success: true, provider: 'FAST2SMS' } : { success: false, failure: smsFailure }; },
    };
  }
  if (request === '../services/mail.service' && parent?.filename.includes('otpAuth.controller')) {
    return { sendOtpEmail: async ({ otp }: any) => { deliveryCalls.push('email'); deliveredEmailOtp = otp; return { success: emailResult }; } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { startLoginOtp, requestRegistrationOtp, verifyRegistrationOtp, resendAuthOtp, verifyLoginOtp } = require('../controllers/otpAuth.controller') as typeof import('../controllers/otpAuth.controller');
Module._load = originalLoad;

const response = () => ({ statusCode: 200, body: undefined as any, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; } });
const user = { id: 'synthetic-user', fullName: 'Test Cadet', email: 'cadet@example.test', emailVerified: true, phone: '+919876543210', mobileVerified: true, role: 'CADET', status: 'ACTIVE' };
knownUsers.set(user.id, user);

const run = async () => {
  process.env.OTP_SECRET = 'synthetic-otp-secret-for-isolated-test-only';
  deliveryCalls.length = 0;
  challenges.clear();
  smsResult = false;
  emailResult = true;
  const fallbackRes: any = response();
  await startLoginOtp({ ip: 'fallback-test', socket: { remoteAddress: 'fallback-test' } } as any, user as any, fallbackRes);
  assert.strictEqual(fallbackRes.statusCode, 200);
  assert.strictEqual(fallbackRes.body.otpRequired, true);
  assert.deepStrictEqual(deliveryCalls, ['email'], 'Login OTP must use email even when mobile is verified.');
  assert.strictEqual(challenges.size, 1, 'Failed SMS challenge is removed; only the email challenge remains.');
  assert.strictEqual([...challenges.values()][0].destination, user.email);
  assert.ok(!JSON.stringify(fallbackRes.body).includes([...challenges.values()][0].otpHash));
  assert.ok(!JSON.stringify(fallbackRes.body).includes('OTP'));

  deliveryCalls.length = 0;
  challenges.clear();
  emailResult = false;
  const failedRes: any = response();
  await startLoginOtp({ ip: 'delivery-failure-test', socket: { remoteAddress: 'delivery-failure-test' } } as any, user as any, failedRes);
  assert.strictEqual(failedRes.statusCode, 503);
  assert.deepStrictEqual(deliveryCalls, ['email']);
  assert.strictEqual(challenges.size, 0, 'No undeliverable OTP challenge remains active.');
  assert.ok(!JSON.stringify(failedRes.body).match(/secret|provider|password|\d{6}/i));

  deliveryCalls.length = 0;
  challenges.clear();
  recentChallengeCount = 5;
  const priorChallenge = { id: 'prior-active-challenge', userId: user.id, destination: user.email, purpose: 'LOGIN', otpHash: 'synthetic-hash', consumedAt: null };
  challenges.set(priorChallenge.id, priorChallenge);
  const limitedRes: any = response();
  await startLoginOtp({ ip: 'rate-limit-preservation-test', socket: { remoteAddress: 'rate-limit-preservation-test' } } as any, user as any, limitedRes);
  assert.strictEqual(limitedRes.statusCode, 429);
  assert.deepStrictEqual(deliveryCalls, [], 'A rate-limited request must not dispatch.');
  assert.strictEqual(priorChallenge.consumedAt, null, 'A rejected request must preserve the existing active OTP.');
  recentChallengeCount = 0;

  deliveryCalls.length = 0;
  challenges.clear();
  emailResult = true;
  const emailUnverifiedRes: any = response();
  await startLoginOtp({ ip: 'email-policy-test', socket: { remoteAddress: 'email-policy-test' } } as any, { ...user, emailVerified: false } as any, emailUnverifiedRes);
  assert.strictEqual(emailUnverifiedRes.statusCode, 403);
  assert.deepStrictEqual(deliveryCalls, [], 'An unverified cadet email is not eligible and SMS is never a fallback.');
  assert.strictEqual(challenges.size, 0);

  deliveryCalls.length = 0;
  challenges.clear();
  smsResult = false;
  const officerEmailRes: any = response();
  const unverifiedOfficer = { ...user, id: 'synthetic-officer', email: 'officer@example.test', emailVerified: false, phone: null, mobileVerified: false, role: 'ADMIN_ANO' };
  knownUsers.set(unverifiedOfficer.id, unverifiedOfficer);
  await startLoginOtp({ ip: 'officer-unverified-email-policy', socket: { remoteAddress: 'officer-unverified-email-policy' } } as any, unverifiedOfficer as any, officerEmailRes);
  assert.strictEqual(officerEmailRes.statusCode, 200);
  assert.strictEqual(officerEmailRes.body.otpRequired, true, 'Officer email ownership does not bypass OTP verification.');
  assert.deepStrictEqual(deliveryCalls, ['email'], 'Provisioned officers may receive OTP at their registered email before emailVerified is set.');
  assert.strictEqual([...challenges.values()][0].destination, unverifiedOfficer.email);

  const legacyMobileChallenge = {
    id: 'legacy-mobile-login-challenge', userId: user.id, destination: user.phone, purpose: 'LOGIN',
    otpHash: 'legacy-synthetic-hash', consumedAt: null, lastSentAt: new Date(Date.now() - 60_000),
    sendCount: 1, attemptCount: 0, expiresAt: new Date(Date.now() + 60_000),
  };
  challenges.set(legacyMobileChallenge.id, legacyMobileChallenge);
  deliveryCalls.length = 0;
  const legacyResendRes: any = response();
  await resendAuthOtp({ ip: 'legacy-mobile-resend', body: { challengeId: legacyMobileChallenge.id } } as any, legacyResendRes);
  assert.strictEqual(legacyResendRes.statusCode, 400);
  assert.deepStrictEqual(deliveryCalls, [], 'Legacy mobile login challenge cannot be resent through SMS.');
  assert.strictEqual(legacyMobileChallenge.otpHash, null, 'Legacy SMS challenge is invalidated.');

  legacyMobileChallenge.otpHash = 'legacy-synthetic-hash';
  legacyMobileChallenge.consumedAt = null;
  const legacyVerifyRes: any = response();
  await verifyLoginOtp({ ip: 'legacy-mobile-verify', body: { challengeId: legacyMobileChallenge.id, otp: '000000' } } as any, legacyVerifyRes);
  assert.strictEqual(legacyVerifyRes.statusCode, 400);
  assert.strictEqual(legacyVerifyRes.body.token, undefined, 'Legacy SMS challenge cannot authenticate.');
  assert.strictEqual(legacyMobileChallenge.otpHash, null, 'Legacy SMS challenge is invalidated during verification too.');
  assert.ok(legacyMobileChallenge.consumedAt);

  // Registration is email-only; mobile registration requests must never send SMS.
  deliveryCalls.length = 0;
  challenges.clear();
  smsFailure = 'NOT_CONFIGURED';
  const mobileFailureRes: any = response();
  await requestRegistrationOtp({ ip: 'registration-mobile-unconfigured', body: { channel: 'mobile', destination: '+919876543210' } } as any, mobileFailureRes);
  assert.strictEqual(mobileFailureRes.statusCode, 400);
  assert.match(mobileFailureRes.body.message, /Email verification is required/i);
  assert.deepStrictEqual(deliveryCalls, [], 'Registration does not request SMS delivery.');
  assert.strictEqual(challenges.size, 0, 'Registration does not create a mobile OTP challenge.');

  deliveryCalls.length = 0;
  emailResult = false;
  const emailFailureRes: any = response();
  await requestRegistrationOtp({ ip: 'registration-email-provider-reject', body: { channel: 'email', destination: 'cadet@example.test' } } as any, emailFailureRes);
  assert.strictEqual(emailFailureRes.statusCode, 503);
  assert.match(emailFailureRes.body.message, /could not deliver the email verification code/i);
  assert.deepStrictEqual(deliveryCalls, ['email']);
  assert.strictEqual(challenges.size, 0, 'Email delivery failure leaves no challenge behind.');

  deliveryCalls.length = 0;
  emailResult = true;
  const emailSuccessRes: any = response();
  await requestRegistrationOtp({ ip: 'registration-email-success', body: { channel: 'email', destination: 'cadet@example.test', name: 'Synthetic Cadet' } } as any, emailSuccessRes);
  assert.strictEqual(emailSuccessRes.statusCode, 200);
  assert.strictEqual(emailSuccessRes.body.success, true);
  assert.strictEqual(challenges.get(emailSuccessRes.body.challengeId).destination, 'cadet@example.test');
  const registrationChallenge = challenges.get(emailSuccessRes.body.challengeId);
  const initialOtpHash = registrationChallenge.otpHash;
  registrationChallenge.lastSentAt = new Date(Date.now() - 31_000);
  deliveryCalls.length = 0;
  const resendRes: any = response();
  await resendAuthOtp({ ip: 'registration-email-resend', body: { challengeId: registrationChallenge.id, name: 'Synthetic Cadet' } } as any, resendRes);
  assert.strictEqual(resendRes.statusCode, 200);
  assert.strictEqual(resendRes.body.success, true);
  assert.deepStrictEqual(deliveryCalls, ['email']);
  assert.strictEqual(registrationChallenge.sendCount, 2);
  assert.notStrictEqual(registrationChallenge.otpHash, initialOtpHash, 'Resend rotates the stored OTP hash.');
  const earlyResend: any = response();
  await resendAuthOtp({ ip: 'registration-email-resend-too-soon', body: { challengeId: registrationChallenge.id, name: 'Synthetic Cadet' } } as any, earlyResend);
  assert.strictEqual(earlyResend.statusCode, 429, 'The existing resend wait remains enforced.');
  const emailVerifyRes: any = response();
  await verifyRegistrationOtp({ ip: 'registration-email-verify', body: { channel: 'email', challengeId: emailSuccessRes.body.challengeId, otp: deliveredEmailOtp } } as any, emailVerifyRes);
  assert.strictEqual(emailVerifyRes.statusCode, 200);
  assert.strictEqual(emailVerifyRes.body.verified, true);
  const expiredOtpRequest: any = response();
  await requestRegistrationOtp({ ip: 'registration-email-expired-request', body: { channel: 'email', destination: 'expired-cadet@example.test', name: 'Synthetic Cadet' } } as any, expiredOtpRequest);
  const expiredChallenge = challenges.get(expiredOtpRequest.body.challengeId);
  expiredChallenge.expiresAt = new Date(Date.now() - 1_000);
  const expiredVerifyRes: any = response();
  await verifyRegistrationOtp({ ip: 'registration-email-expired', body: { channel: 'email', challengeId: expiredChallenge.id, otp: deliveredEmailOtp } } as any, expiredVerifyRes);
  assert.strictEqual(expiredVerifyRes.statusCode, 400, 'An expired registration challenge cannot be verified.');

  deliveryCalls.length = 0;
  challenges.clear();
  const firstLoginRes: any = response();
  await startLoginOtp({ ip: 'duplicate-challenge-first', socket: { remoteAddress: 'duplicate-challenge-first' } } as any, user as any, firstLoginRes);
  const firstChallenge = challenges.get(firstLoginRes.body.challengeId);
  const secondLoginRes: any = response();
  await startLoginOtp({ ip: 'duplicate-challenge-second', socket: { remoteAddress: 'duplicate-challenge-second' } } as any, user as any, secondLoginRes);
  const activeChallenges = [...challenges.values()].filter((challenge) => challenge.userId === user.id && !challenge.consumedAt);
  assert.strictEqual(firstChallenge.consumedAt instanceof Date, true, 'A new successful login invalidates the prior challenge.');
  assert.strictEqual(activeChallenges.length, 1, 'Only the newest login OTP remains active.');

  delete process.env.OTP_SECRET;
  console.log('[PASS] Login OTP uses email only even when a verified mobile number exists.');
  console.log('[PASS] Email delivery failure returns controlled 503 and removes undeliverable challenges.');
  console.log('[PASS] Rate-limited login preserves the prior active email challenge; unverified cadet email is rejected.');
  console.log('[PASS] Unverified officer email may receive login OTP without bypassing OTP verification.');
  console.log('[PASS] Repeated successful login leaves only one active OTP challenge.');
  console.log('[PASS] Legacy mobile login challenges cannot be resent or redeemed.');
  console.log('[PASS] Registration sends and verifies email OTP; mobile registration requests are rejected without SMS.');
};

run().catch((error) => { console.error(error); process.exitCode = 1; });
