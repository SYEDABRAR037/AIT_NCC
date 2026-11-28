import assert from 'node:assert';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Role, AccountStatus, OtpPurpose } from '@prisma/client';
import {
  DEFAULT_TRUSTED_DEVICE_TTL_HOURS,
  getTrustedDeviceCookieName,
  hashTrustedDeviceToken,
  isAccountEligibleForTrustedDevice,
  isLoginOtpExemptForStagingAccount,
  isTrustedDeviceFeatureEnabled,
} from '../services/trustedDevicePolicy';
import { validateRuntimeConfig } from '../runtimeConfig';

const Module = require('module');

// In-memory mock state
const users = new Map<string, any>();
const challenges = new Map<string, any>();
const authSessions = new Map<string, any>();
const trustedDevices = new Map<string, any>();
const recoveryChallenges = new Map<string, any>();
const auditLogs: any[] = [];
let deliveredEmailOtp = '';

const ANO_ID = '077a5d47-2427-405b-aa0d-a18c579c1ff8';
const PS_ID = '074f4e83-63c6-4fff-89b0-45b9e0653bfa';
const SENIOR_ID = '11379478-63b5-43ae-9936-37ab6d3453d0';
const CADET_ID = 'cad-0000-0000-0000-000000000001';

const TEST_PASS = 'StagingTestPass@2026!';
const TEST_PASS_HASH = bcrypt.hashSync(TEST_PASS, 4);

function resetFixtures() {
  users.clear();
  challenges.clear();
  authSessions.clear();
  trustedDevices.clear();
  recoveryChallenges.clear();
  auditLogs.length = 0;
  deliveredEmailOtp = '';

  users.set(ANO_ID, {
    id: ANO_ID,
    fullName: 'NCC Staging ANO Admin',
    regimentalNumber: 'ncc.ano.admin',
    collegeRollNumber: 'STG-ROLL-ANO-ADMIN',
    email: 'ncc.aitpune+ano@gmail.com',
    phone: null,
    year: 'Faculty',
    branch: 'Administration',
    platoonName: 'Senior Division',
    passwordHash: TEST_PASS_HASH,
    role: Role.ADMIN_ANO,
    status: AccountStatus.ACTIVE,
    emailVerified: true,
    mobileVerified: false,
    profilePhotoUrl: null,
  });
  users.set(PS_ID, {
    id: PS_ID,
    fullName: 'NCC Staging Platoon Senior',
    regimentalNumber: 'ncc.platoon.senior',
    collegeRollNumber: 'STG-ROLL-PLATOON-SR',
    email: 'ncc.aitpune+ps@gmail.com',
    phone: null,
    year: 'TE',
    branch: 'Engineering',
    platoonName: 'Senior Division',
    passwordHash: TEST_PASS_HASH,
    role: Role.PLATOON_SENIOR,
    status: AccountStatus.ACTIVE,
    emailVerified: true,
    mobileVerified: false,
    profilePhotoUrl: null,
  });
  users.set(SENIOR_ID, {
    id: SENIOR_ID,
    fullName: 'NCC Staging Senior Cadet',
    regimentalNumber: 'ncc.senior.cadet',
    collegeRollNumber: 'STG-ROLL-SENIOR-CDT',
    email: 'ncc.aitpune+senior@gmail.com',
    phone: null,
    year: 'TE',
    branch: 'Engineering',
    platoonName: 'Senior Division',
    passwordHash: TEST_PASS_HASH,
    role: Role.SENIOR,
    status: AccountStatus.ACTIVE,
    emailVerified: true,
    mobileVerified: false,
    profilePhotoUrl: null,
  });
  users.set(CADET_ID, {
    id: CADET_ID,
    fullName: 'Regular Cadet',
    regimentalNumber: 'MH2025SDIA4121092',
    collegeRollNumber: '250018',
    email: 'cadet@aitpune.test',
    phone: '+919876543210',
    year: 'SE',
    branch: 'Engineering',
    platoonName: 'Senior Division',
    passwordHash: TEST_PASS_HASH,
    role: Role.CADET,
    status: AccountStatus.ACTIVE,
    emailVerified: true,
    mobileVerified: false,
    profilePhotoUrl: null,
  });
}

const fakePrisma: any = {
  user: {
    findFirst: async ({ where }: any) => {
      for (const u of users.values()) {
        if (where?.OR) {
          const match = where.OR.some((cond: any) => {
            if (cond.email?.equals && u.email.toLowerCase() === cond.email.equals.toLowerCase()) return true;
            if (cond.regimentalNumber?.equals && u.regimentalNumber.toLowerCase() === cond.regimentalNumber.equals.toLowerCase()) return true;
            if (cond.collegeRollNumber?.equals && u.collegeRollNumber.toLowerCase() === cond.collegeRollNumber.equals.toLowerCase()) return true;
            return false;
          });
          if (match) return { ...u };
        }
      }
      return null;
    },
    findUnique: async ({ where }: any) => {
      const u = users.get(where.id);
      return u ? { ...u } : null;
    },
    update: async ({ where, data }: any) => {
      const u = users.get(where.id);
      if (!u) throw new Error('User not found');
      Object.assign(u, data);
      return { ...u };
    },
  },
  otpChallenge: {
    create: async ({ data }: any) => {
      const ch = { ...data, createdAt: new Date(), lastSentAt: new Date(), sendCount: 1, attemptCount: 0, consumedAt: null, verifiedAt: null, proofExpiresAt: null };
      challenges.set(ch.id, ch);
      return ch;
    },
    findUnique: async ({ where }: any) => {
      const ch = challenges.get(where.id);
      if (!ch) return null;
      return { ...ch, user: ch.userId ? users.get(ch.userId) || null : null };
    },
    delete: async ({ where }: any) => { challenges.delete(where.id); return {}; },
    deleteMany: async () => ({ count: 0 }),
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const ch of challenges.values()) {
        if (where.id && ch.id !== where.id) continue;
        if (where.userId && ch.userId !== where.userId) continue;
        if (where.purpose && ch.purpose !== where.purpose) continue;
        if (where.consumedAt === null && ch.consumedAt !== null) continue;
        if (where.otpHash && ch.otpHash !== where.otpHash) continue;
        if (where.expiresAt?.gt && ch.expiresAt <= where.expiresAt.gt) continue;
        if (data.consumedAt) ch.consumedAt = data.consumedAt;
        if (Object.prototype.hasOwnProperty.call(data, 'otpHash')) ch.otpHash = data.otpHash;
        if (data.attemptCount?.increment) ch.attemptCount += data.attemptCount.increment;
        count += 1;
      }
      return { count };
    },
    count: async () => 0,
  },
  authSession: {
    create: async ({ data }: any) => {
      const s = { id: crypto.randomUUID(), revokedAt: null, createdAt: new Date(), ...data };
      authSessions.set(s.id, s);
      return s;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const s of authSessions.values()) {
        if (where.id && s.id !== where.id) continue;
        if (where.userId && s.userId !== where.userId) continue;
        if (where.revokedAt === null && s.revokedAt !== null) continue;
        if (data.revokedAt) s.revokedAt = data.revokedAt;
        count += 1;
      }
      return { count };
    },
  },
  trustedDevice: {
    create: async ({ data }: any) => {
      const d = { id: crypto.randomUUID(), revokedAt: null, createdAt: new Date(), ...data };
      trustedDevices.set(d.id, d);
      return d;
    },
    findUnique: async ({ where }: any) => {
      for (const d of trustedDevices.values()) {
        if (where.tokenHash && d.tokenHash === where.tokenHash) return { ...d };
      }
      return null;
    },
    findMany: async ({ where, select }: any) => {
      const out: any[] = [];
      for (const d of trustedDevices.values()) {
        if (where.userId && d.userId !== where.userId) continue;
        if (where.revokedAt === null && d.revokedAt !== null) continue;
        if (where.expiresAt?.gt && d.expiresAt <= where.expiresAt.gt) continue;
        if (select) {
          const picked: any = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) picked[k] = d[k];
          }
          out.push(picked);
        } else {
          out.push({ ...d });
        }
      }
      return out;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const d of trustedDevices.values()) {
        if (where.id && d.id !== where.id) continue;
        if (where.userId && d.userId !== where.userId) continue;
        if (where.revokedAt === null && d.revokedAt !== null) continue;
        if (where.expiresAt?.gt && d.expiresAt <= where.expiresAt.gt) continue;
        if (data.lastUsedAt) d.lastUsedAt = data.lastUsedAt;
        if (data.revokedAt) d.revokedAt = data.revokedAt;
        count += 1;
      }
      return { count };
    },
  },
  recoveryChallenge: {
    findUnique: async ({ where }: any) => {
      const rc = recoveryChallenges.get(where.id);
      if (!rc) return null;
      return { ...rc, user: rc.userId ? users.get(rc.userId) || null : null };
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const rc of recoveryChallenges.values()) {
        if (where.id && rc.id !== where.id) continue;
        if (where.userId && rc.userId !== where.userId) continue;
        if (where.usedAt === null && rc.usedAt !== null) continue;
        if (data.usedAt) rc.usedAt = data.usedAt;
        count += 1;
      }
      return { count };
    },
  },
  auditLog: {
    create: async ({ data }: any) => {
      auditLogs.push(data);
      return data;
    },
  },
  notification: {
    create: async () => ({}),
  },
  $transaction: async (fnOrArray: any) => {
    if (Array.isArray(fnOrArray)) return Promise.all(fnOrArray);
    return fnOrArray(fakePrisma);
  },
};

const originalLoad = Module._load;
Module._load = function (request: string, parent: any, isMain: boolean) {
  if (request === '../db' && parent?.filename.includes('controllers')) {
    return { prisma: fakePrisma };
  }
  if (request === '../services/mail.service' && parent?.filename.includes('controllers')) {
    return {
      sendOtpEmail: async ({ otp }: any) => {
        deliveredEmailOtp = otp;
        return { success: true };
      },
    };
  }
  if (request === '../services/attendanceNotification.service' && parent?.filename.includes('controllers')) {
    return {
      normalizePhoneNumber: (p: string) => ({ isValid: true, normalized: p }),
      sendOtpSmsWithResult: async () => ({ success: true, provider: 'TEST' }),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const {
  login,
  logout,
  changeMyPassword,
  listMyTrustedDevices,
  revokeMyTrustedDevice,
  revokeAllMyTrustedDevices,
} = require('../controllers/auth.controller') as typeof import('../controllers/auth.controller');
const { verifyLoginOtp } = require('../controllers/otpAuth.controller') as typeof import('../controllers/otpAuth.controller');
const { updateUserStatus } = require('../controllers/admin.controller') as typeof import('../controllers/admin.controller');
const { resetPassword } = require('../controllers/recovery.controller') as typeof import('../controllers/recovery.controller');
const jwt = require('jsonwebtoken');
Module._load = originalLoad;

function mockRes() {
  const cookies: Record<string, { value: string; options: any }> = {};
  const clearedCookies: string[] = [];
  const res: any = {
    statusCode: 200,
    body: undefined,
    headers: {} as Record<string, string>,
    cookies,
    clearedCookies,
    status(code: number) { this.statusCode = code; return this; },
    json(data: any) { this.body = data; return this; },
    setHeader(k: string, v: string) { this.headers[k] = v; },
    cookie(name: string, value: string, options: any) { cookies[name] = { value, options }; return this; },
    clearCookie(name: string) { clearedCookies.push(name); delete cookies[name]; return this; },
  };
  return res;
}

async function run() {
  process.env.JWT_SECRET = 'jwt_secret_for_trusted_device_test_suite_32chars';
  process.env.OTP_SECRET = 'otp_secret_for_trusted_device_test_suite_32chars';
  process.env.TRUSTED_DEVICE_SECRET = 'td_secret_for_trusted_device_test_suite_32_chars';
  process.env.NCC_STAGING_TRUSTED_DEVICE_ENABLED = 'true';
  process.env.NODE_ENV = 'test';
  delete process.env.RENDER;

  // 1. Policy & environment gating tests
  assert.strictEqual(isTrustedDeviceFeatureEnabled({}), false, 'Default must be disabled');
  assert.strictEqual(
    isTrustedDeviceFeatureEnabled({
      NODE_ENV: 'production',
      NCC_STAGING_TRUSTED_DEVICE_ENABLED: 'true',
      TRUSTED_DEVICE_SECRET: process.env.TRUSTED_DEVICE_SECRET,
      JWT_SECRET: process.env.JWT_SECRET,
      OTP_SECRET: process.env.OTP_SECRET,
    }),
    false,
    'Production without Render staging identity must never activate feature'
  );
  assert.strictEqual(
    isTrustedDeviceFeatureEnabled({
      NODE_ENV: 'production',
      RENDER: 'true',
      RENDER_SERVICE_ID: 'srv-wrong-production-service',
      RENDER_SERVICE_NAME: 'ait-ncc-backend',
      RENDER_GIT_BRANCH: 'main',
      RENDER_EXTERNAL_URL: 'https://ait-ncc-backend.onrender.com',
      IS_PULL_REQUEST: 'false',
      NCC_STAGING_TRUSTED_DEVICE_ENABLED: 'true',
      TRUSTED_DEVICE_SECRET: process.env.TRUSTED_DEVICE_SECRET,
    }),
    false,
    'Wrong Render service must not activate feature'
  );
  assert.strictEqual(
    isTrustedDeviceFeatureEnabled({
      NODE_ENV: 'production',
      RENDER: 'true',
      RENDER_SERVICE_ID: 'srv-dc2j1eec6qcc73f6i8t0',
      RENDER_SERVICE_NAME: 'ait-ncc-backend-staging',
      RENDER_GIT_BRANCH: 'ncc-backend-staging',
      RENDER_EXTERNAL_URL: 'https://ait-ncc-backend-staging.onrender.com',
      IS_PULL_REQUEST: 'false',
      NCC_STAGING_TRUSTED_DEVICE_ENABLED: 'true',
      TRUSTED_DEVICE_SECRET: process.env.TRUSTED_DEVICE_SECRET,
    }),
    true,
    'Exact Render staging identity must activate feature'
  );
  assert.throws(
    () =>
      validateRuntimeConfig({
        JWT_SECRET: process.env.JWT_SECRET,
        OTP_SECRET: process.env.OTP_SECRET,
        DATABASE_URL: 'postgresql://localhost:5432/test',
        NCC_STAGING_TRUSTED_DEVICE_ENABLED: 'true',
        TRUSTED_DEVICE_SECRET: 'short',
      }),
    /TRUSTED_DEVICE_SECRET/
  );
  assert.strictEqual(isAccountEligibleForTrustedDevice({ id: ANO_ID, role: Role.PLATOON_SENIOR }), false, 'Wrong role for allowlisted ID must be rejected');
  assert.strictEqual(isAccountEligibleForTrustedDevice({ id: CADET_ID, role: Role.CADET }), false, 'Cadet must never be eligible');
  console.log('[PASS] Policy gating, production block, and ID+role allowlist checks');

  // 2. Test all 3 staging roles: First login requires OTP -> Trust device -> Second login skips OTP
  resetFixtures();
  const issuedCookies: Record<string, string> = {};
  const issuedDeviceIds: Record<string, string> = {};

  for (const [id, username, role] of [
    [ANO_ID, 'ncc.ano.admin', Role.ADMIN_ANO],
    [PS_ID, 'ncc.platoon.senior', Role.PLATOON_SENIOR],
    [SENIOR_ID, 'ncc.senior.cadet', Role.SENIOR],
  ] as const) {
    // First login: must require OTP
    const res1 = mockRes();
    await login({ body: { identifier: username, password: TEST_PASS }, ip: '127.0.0.1', headers: {} } as any, res1);
    assert.strictEqual(res1.statusCode, 200);
    assert.strictEqual(res1.body.otpRequired, true, `${username} first login must require OTP`);
    assert.strictEqual(res1.body.trustedDeviceEligible, true, `${username} must be eligible`);

    // Verify OTP with trustDevice: true
    const resOtp = mockRes();
    await verifyLoginOtp(
      { body: { challengeId: res1.body.challengeId, otp: deliveredEmailOtp, trustDevice: true }, ip: '127.0.0.1', headers: { 'user-agent': 'TestBrowser/1.0' } } as any,
      resOtp
    );
    assert.strictEqual(resOtp.statusCode, 200);
    assert.strictEqual(resOtp.body.trustedDeviceIssued, true);
    assert.strictEqual(resOtp.body.user.role, role);

    const cookieName = getTrustedDeviceCookieName(id);
    const cookieObj = resOtp.cookies[cookieName];
    assert.ok(cookieObj, `HttpOnly cookie ${cookieName} must be set`);
    assert.strictEqual(cookieObj.options.httpOnly, true);
    assert.strictEqual(cookieObj.options.maxAge, DEFAULT_TRUSTED_DEVICE_TTL_HOURS * 3600 * 1000);
    issuedCookies[id] = cookieObj.value;

    // Verify DB stores only HMAC-SHA256 hash, never raw token
    const expectedHash = hashTrustedDeviceToken(cookieObj.value);
    const stored = Array.from(trustedDevices.values()).find((d) => d.userId === id);
    assert.ok(stored);
    assert.strictEqual(stored.tokenHash, expectedHash);
    assert.notStrictEqual(stored.tokenHash, cookieObj.value);
    issuedDeviceIds[id] = stored.id;

    // Logout revokes AuthSession, NOT TrustedDevice
    const resLogout = mockRes();
    await logout({ headers: { authorization: `Bearer ${resOtp.body.token}` }, cookies: {} } as any, resLogout);
    assert.strictEqual(resLogout.statusCode, 200);
    assert.strictEqual(trustedDevices.get(stored.id).revokedAt, null, 'Logout must not revoke trusted device');

    // Second login with valid password + HttpOnly trusted cookie skips OTP
    const res2 = mockRes();
    await login(
      { body: { identifier: username, password: TEST_PASS }, cookies: { [cookieName]: cookieObj.value }, ip: '127.0.0.1', headers: {} } as any,
      res2
    );
    assert.strictEqual(res2.statusCode, 200);
    assert.strictEqual(res2.body.trustedDeviceUsed, true, `${username} must skip OTP on trusted device`);
    assert.ok(res2.body.token);
    assert.strictEqual(res2.body.user.role, role);
  }
  console.log('[PASS] All 3 roles: initial OTP -> HttpOnly trusted cookie -> logout independence -> trusted login skips OTP');

  // 3. Wrong password with valid trusted cookie is rejected (401)
  const resWrongPass = mockRes();
  await login(
    {
      body: { identifier: 'ncc.ano.admin', password: 'WrongPassword!123' },
      cookies: { [getTrustedDeviceCookieName(ANO_ID)]: issuedCookies[ANO_ID] },
      ip: '127.0.0.2',
      headers: {},
    } as any,
    resWrongPass
  );
  assert.strictEqual(resWrongPass.statusCode, 401);
  console.log('[PASS] Wrong password rejected even with valid trusted cookie');

  // 4. Token belonging to another account is rejected & falls back to OTP
  const resCrossAcct = mockRes();
  await login(
    {
      body: { identifier: 'ncc.platoon.senior', password: TEST_PASS },
      cookies: { [getTrustedDeviceCookieName(PS_ID)]: issuedCookies[ANO_ID] }, // ANO token presented for PS
      ip: '127.0.0.3',
      headers: {},
    } as any,
    resCrossAcct
  );
  assert.strictEqual(resCrossAcct.statusCode, 200);
  assert.strictEqual(resCrossAcct.body.otpRequired, true, 'Cross-account token must require OTP');
  console.log('[PASS] Cross-account trusted token rejected (requires OTP)');

  // 5. New device (no cookie) requires OTP
  const resNewDev = mockRes();
  await login({ body: { identifier: 'ncc.ano.admin', password: TEST_PASS }, cookies: {}, ip: '127.0.0.4', headers: {} } as any, resNewDev);
  assert.strictEqual(resNewDev.body.otpRequired, true);
  console.log('[PASS] New device without cookie requires OTP');

  // 6. Expired token requires OTP
  const anoDevice = trustedDevices.get(issuedDeviceIds[ANO_ID]);
  anoDevice.expiresAt = new Date(Date.now() - 1000);
  const resExpired = mockRes();
  await login(
    {
      body: { identifier: 'ncc.ano.admin', password: TEST_PASS },
      cookies: { [getTrustedDeviceCookieName(ANO_ID)]: issuedCookies[ANO_ID] },
      ip: '127.0.0.5',
      headers: {},
    } as any,
    resExpired
  );
  assert.strictEqual(resExpired.body.otpRequired, true, 'Expired token must require OTP');
  anoDevice.expiresAt = new Date(Date.now() + 72 * 3600 * 1000); // restore for next test
  console.log('[PASS] Expired trusted token requires OTP');

  // 7. Device management ownership & individual revocation
  const resList = mockRes();
  await listMyTrustedDevices({ user: users.get(ANO_ID) } as any, resList);
  assert.strictEqual(resList.body.devices.length, 1);
  assert.strictEqual(resList.body.devices[0].tokenHash, undefined, 'tokenHash must never be returned');

  // PS cannot revoke ANO's device
  const resCrossRevoke = mockRes();
  await revokeMyTrustedDevice({ user: users.get(PS_ID), params: { deviceId: issuedDeviceIds[ANO_ID] } } as any, resCrossRevoke);
  assert.strictEqual(resCrossRevoke.statusCode, 404, 'Cannot revoke another user device');

  // ANO revokes own device -> subsequent login requires OTP
  const resOwnRevoke = mockRes();
  await revokeMyTrustedDevice({ user: users.get(ANO_ID), params: { deviceId: issuedDeviceIds[ANO_ID] } } as any, resOwnRevoke);
  assert.strictEqual(resOwnRevoke.statusCode, 200);
  const resAfterRevoke = mockRes();
  await login(
    {
      body: { identifier: 'ncc.ano.admin', password: TEST_PASS },
      cookies: { [getTrustedDeviceCookieName(ANO_ID)]: issuedCookies[ANO_ID] },
      ip: '127.0.0.6',
      headers: {},
    } as any,
    resAfterRevoke
  );
  assert.strictEqual(resAfterRevoke.body.otpRequired, true, 'Revoked token must require OTP');
  console.log('[PASS] Device management ownership enforcement and individual revocation');

  // 8. Password change revokes trusted devices (PS)
  const resPwChange = mockRes();
  await changeMyPassword(
    { user: users.get(PS_ID), body: { currentPassword: TEST_PASS, newPassword: 'NewStagingPass@2026!' } } as any,
    resPwChange
  );
  assert.strictEqual(resPwChange.statusCode, 200);
  assert.ok(trustedDevices.get(issuedDeviceIds[PS_ID]).revokedAt, 'Password change must revoke trusted devices');
  console.log('[PASS] Password change revokes trusted devices');

  // 9. Password reset revokes trusted devices (ANO)
  const anoDeviceForReset = await fakePrisma.trustedDevice.create({
    data: {
      userId: ANO_ID,
      tokenHash: hashTrustedDeviceToken('reset-test-token')!,
      deviceLabel: 'Reset Test Browser',
      expiresAt: new Date(Date.now() + 72 * 3600 * 1000),
      lastUsedAt: new Date(),
    },
  });
  const recoveryId = crypto.randomUUID();
  recoveryChallenges.set(recoveryId, {
    id: recoveryId,
    userId: ANO_ID,
    lookupHash: 'lookup',
    otpHash: 'otp',
    expiresAt: new Date(Date.now() + 60_000),
    verifiedAt: new Date(),
    usedAt: null,
  });
  const resetToken = jwt.sign({ userId: ANO_ID, recoveryId, purpose: 'PASSWORD_RESET' }, process.env.JWT_SECRET!, { expiresIn: '10m' });
  const resReset = mockRes();
  await resetPassword({ body: { resetToken, newPassword: 'ResetStagingPass@2026!', confirmPassword: 'ResetStagingPass@2026!' } } as any, resReset);
  assert.strictEqual(resReset.statusCode, 200);
  assert.ok(trustedDevices.get(anoDeviceForReset.id).revokedAt, 'Password reset must revoke trusted devices');
  console.log('[PASS] Password reset revokes trusted devices');

  // 10. Account deactivation revokes trusted devices (SENIOR)
  const resDeactivate = mockRes();
  await updateUserStatus(
    { user: users.get(ANO_ID), params: { id: SENIOR_ID }, body: { status: AccountStatus.INACTIVE } } as any,
    resDeactivate
  );
  assert.strictEqual(resDeactivate.statusCode, 200);
  assert.ok(trustedDevices.get(issuedDeviceIds[SENIOR_ID]).revokedAt, 'Deactivation must revoke trusted devices');
  console.log('[PASS] Account deactivation revokes trusted devices');

  // 10. Revoke-all endpoint works for any authenticated user
  const resRevokeAll = mockRes();
  await revokeAllMyTrustedDevices({ user: users.get(ANO_ID) } as any, resRevokeAll);
  assert.strictEqual(resRevokeAll.statusCode, 200);
  console.log('[PASS] Revoke-all endpoint works');

  // 11. Cadet login & OTP behavior unchanged
  const resCadet = mockRes();
  await login({ body: { identifier: 'MH2025SDIA4121092', password: TEST_PASS }, ip: '127.0.0.7', headers: {} } as any, resCadet);
  assert.strictEqual(resCadet.statusCode, 200);
  assert.strictEqual(resCadet.body.otpRequired, true);
  assert.strictEqual(resCadet.body.trustedDeviceEligible, false);
  console.log('[PASS] Existing cadet login & OTP behavior unchanged');

  // 12. Audit logs recorded
  const actions = new Set(auditLogs.map((l) => l.action));
  assert.ok(actions.has('AUTH_TRUSTED_DEVICE_ISSUED'));
  assert.ok(actions.has('AUTH_TRUSTED_DEVICE_LOGIN'));
  assert.ok(actions.has('AUTH_TRUSTED_DEVICE_REVOKED'));
  assert.ok(actions.has('AUTH_TRUSTED_DEVICES_REVOKED_ALL'));
  console.log('[PASS] All trusted-device audit events persisted');

  // 13. Staging-only login OTP exemption for exact 3 accounts
  assert.strictEqual(isLoginOtpExemptForStagingAccount({ id: ANO_ID, role: Role.ADMIN_ANO }, {}), false, 'OTP exemption disabled by default');
  assert.strictEqual(
    isLoginOtpExemptForStagingAccount(
      { id: ANO_ID, role: Role.ADMIN_ANO },
      { NODE_ENV: 'production', NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED: 'true' }
    ),
    false,
    'Production must never activate OTP exemption'
  );
  assert.strictEqual(
    isLoginOtpExemptForStagingAccount(
      { id: ANO_ID, role: Role.PLATOON_SENIOR },
      { NODE_ENV: 'test', NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED: 'true' }
    ),
    false,
    'Wrong role for allowlisted ID must not be exempt'
  );
  assert.strictEqual(
    isLoginOtpExemptForStagingAccount(
      { id: CADET_ID, role: Role.CADET },
      { NODE_ENV: 'test', NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED: 'true' }
    ),
    false,
    'Cadet must never be exempt from OTP'
  );

  resetFixtures();
  process.env.NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED = 'true';
  for (const [username, role] of [
    ['ncc.ano.admin', Role.ADMIN_ANO],
    ['ncc.platoon.senior', Role.PLATOON_SENIOR],
    ['ncc.senior.cadet', Role.SENIOR],
  ] as const) {
    const resExempt = mockRes();
    await login({ body: { identifier: username, password: TEST_PASS }, cookies: {}, ip: '127.0.0.10', headers: {} } as any, resExempt);
    assert.strictEqual(resExempt.statusCode, 200);
    assert.strictEqual(resExempt.body.otpExemptStaging, true, `${username} must login without OTP when exemption enabled`);
    assert.strictEqual(resExempt.body.otpRequired, undefined);
    assert.ok(resExempt.body.token);
    assert.strictEqual(resExempt.body.user.role, role);
  }
  const resExemptWrongPw = mockRes();
  await login({ body: { identifier: 'ncc.ano.admin', password: 'WrongPassword!' }, cookies: {}, ip: '127.0.0.11', headers: {} } as any, resExemptWrongPw);
  assert.strictEqual(resExemptWrongPw.statusCode, 401, 'Wrong password must still be rejected');
  const resCadetStillOtp = mockRes();
  await login({ body: { identifier: 'MH2025SDIA4121092', password: TEST_PASS }, cookies: {}, ip: '127.0.0.12', headers: {} } as any, resCadetStillOtp);
  assert.strictEqual(resCadetStillOtp.body.otpRequired, true, 'Cadet must still require OTP');

  process.env.NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED = 'false';
  const resReenabled = mockRes();
  await login({ body: { identifier: 'ncc.ano.admin', password: TEST_PASS }, cookies: {}, ip: '127.0.0.13', headers: {} } as any, resReenabled);
  assert.strictEqual(resReenabled.body.otpRequired, true, 'Disabling exemption must immediately restore OTP');
  console.log('[PASS] Staging-only OTP exemption (all 3 roles, wrong password, cadet unchanged, re-enable toggle)');

  console.log('\nALL TRUSTED-DEVICE SECURITY TESTS PASSED.');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
