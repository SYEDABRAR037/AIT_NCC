import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  evaluateSyntheticPasswordOnlyLogin,
  hasRestrictedStagingAdminIdentity,
  ISOLATED_ADMIN_TEST_CONSTANTS,
  isRestrictedStagingAdminCandidate,
  isRestrictedStagingAdminRequestAllowed,
  isSyntheticPasswordOnlyLoginAllowed,
  STAGING_OFFICER_TEST_CONSTANTS,
  STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS,
} from '../services/syntheticTestAuthPolicy';

const Module = require('node:module');

const stagingRenderEnv = {
  NODE_ENV: 'production',
  RENDER: 'true',
  RENDER_SERVICE_ID: STAGING_OFFICER_TEST_CONSTANTS.renderServiceId,
  RENDER_SERVICE_NAME: STAGING_OFFICER_TEST_CONSTANTS.renderServiceName,
  RENDER_GIT_BRANCH: 'ncc-backend-staging',
  RENDER_EXTERNAL_URL: STAGING_OFFICER_TEST_CONSTANTS.renderExternalUrl,
  IS_PULL_REQUEST: 'false',
  NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true',
  NCC_SYNTHETIC_PASSWORD_ONLY_EXPECTED_SERVICE_ID: STAGING_OFFICER_TEST_CONSTANTS.renderServiceId,
};

const isolatedAdminEnv = {
  NODE_ENV: 'development',
  NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true',
  NCC_ISOLATED_ADMIN_BACKEND: 'true',
};

const seniorFixture = {
  id: 'syn-senior-id',
  fullName: STAGING_OFFICER_TEST_CONSTANTS.seniorFullName,
  regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorRegimentalNumber,
  collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber,
  email: STAGING_OFFICER_TEST_CONSTANTS.seniorEmail,
  phone: null,
  year: 'First Year',
  branch: 'Synthetic Test Branch',
  platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
  role: 'SENIOR',
  status: 'ACTIVE',
  profilePhotoUrl: null,
  enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
  emailVerified: false,
  mobileVerified: false,
};

const platoonSeniorFixture = {
  id: 'syn-ps-id',
  fullName: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorFullName,
  regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername,
  collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorCollegeRollNumber,
  email: 'platoon.senior.test@ncc.local.test',
  phone: null,
  year: 'First Year',
  branch: 'Synthetic Test Branch',
  platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
  role: 'PLATOON_SENIOR',
  status: 'ACTIVE',
  profilePhotoUrl: null,
  enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
  emailVerified: false,
  mobileVerified: false,
};

const isolatedAdminFixture = {
  id: 'syn-admin-id',
  fullName: ISOLATED_ADMIN_TEST_CONSTANTS.fullName,
  regimentalNumber: ISOLATED_ADMIN_TEST_CONSTANTS.username,
  collegeRollNumber: ISOLATED_ADMIN_TEST_CONSTANTS.collegeRollNumber,
  email: 'admin.ano.local.test@ncc.local.test',
  phone: null,
  year: 'Staff',
  branch: 'Synthetic Isolated Admin',
  platoonName: ISOLATED_ADMIN_TEST_CONSTANTS.platoonName,
  role: 'ADMIN_ANO',
  status: 'ACTIVE',
  profilePhotoUrl: null,
  enrollmentDetails: ISOLATED_ADMIN_TEST_CONSTANTS.enrollmentDetails,
  emailVerified: false,
  mobileVerified: false,
};

const stagingReadOnlyAdminFixture = {
  id: 'syn-staging-admin-id',
  fullName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.fullName,
  regimentalNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.username,
  collegeRollNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber,
  email: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email,
  phone: null,
  year: 'Staff',
  branch: 'Synthetic Staging Test',
  platoonName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName,
  role: 'ADMIN_ANO',
  status: 'ACTIVE',
  profilePhotoUrl: null,
  enrollmentDetails: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.enrollmentDetails,
  emailVerified: false,
  mobileVerified: false,
};

async function runPolicyTests(): Promise<void> {
  // Approved synthetic officers on local non-prod and pinned Render staging
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'senior.test', env: stagingRenderEnv }), true);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: stagingRenderEnv }), true);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: stagingReadOnlyAdminFixture, identifier: 'admin.ano.test', env: stagingRenderEnv }), true);
  assert.equal(isRestrictedStagingAdminCandidate(stagingReadOnlyAdminFixture), true);
  assert.equal(hasRestrictedStagingAdminIdentity({ ...stagingReadOnlyAdminFixture, enrollmentDetails: 'tampered marker' }), true);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/auth/me'), true);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/admin/dashboard?refresh=1'), true);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/admin/users'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/reviews/pending'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/reviews/application/cadet-1'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('POST', '/api/reviews/cadet-1/action'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/admin/pending-reviews'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/admin/audit-logs'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/attendance/sessions'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('POST', '/api/admin/dashboard'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('DELETE', '/api/admin/events/1'), false);
  assert.equal(isRestrictedStagingAdminRequestAllowed('PATCH', '/api/admin/users/1/role'), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...stagingReadOnlyAdminFixture, enrollmentDetails: 'real data' }, identifier: 'admin.ano.test', env: stagingRenderEnv }), false);

  // Approved isolated Admin ANO strictly inside isolated local runtime only
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: isolatedAdminFixture, identifier: ISOLATED_ADMIN_TEST_CONSTANTS.username, env: isolatedAdminEnv }), true);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: stagingRenderEnv }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { NODE_ENV: 'development', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { ...isolatedAdminEnv, NODE_ENV: 'production' } }).allowed, false);

  // Staging officers rejected in isolated admin runtime
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: seniorFixture, identifier: 'senior.test', env: isolatedAdminEnv }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: isolatedAdminEnv }).allowed, false);

  // Production and unpinned hosts always fail closed
  const prodRenderEnv = {
    ...stagingRenderEnv,
    RENDER_SERVICE_ID: 'srv-production-123',
    RENDER_SERVICE_NAME: 'ait-ncc',
    RENDER_EXTERNAL_URL: 'https://ait-ncc.onrender.com',
  };
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'senior.test', env: prodRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: prodRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'senior.test', env: { NODE_ENV: 'production', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'senior.test', env: { NODE_ENV: 'test', VERCEL: '1', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({
    user: seniorFixture,
    identifier: 'senior.test',
    env: { ...stagingRenderEnv, RENDER_GIT_BRANCH: undefined },
  }), false);

  // Legacy broad exemption flag does NOT enable password-only login for anyone
  const legacyBroadOnlyEnv = { NODE_ENV: 'test', NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED: 'true' };
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'senior.test', env: legacyBroadOnlyEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: legacyBroadOnlyEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { ...legacyBroadOnlyEnv, NCC_ISOLATED_ADMIN_BACKEND: 'true' } }), false);

  // Identifier mismatch / impersonation / non-ACTIVE / non-allowlisted roles fail closed
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: platoonSeniorFixture.collegeRollNumber, env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, status: 'HOLD' }, identifier: 'senior.test', env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, platoonName: 'Alpha' }, identifier: 'senior.test', env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...platoonSeniorFixture, enrollmentDetails: 'Real user' }, identifier: 'platoon.senior.test', env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...isolatedAdminFixture, email: 'real.admin@aitpune.edu.in' }, identifier: 'admin.ano.test', env: isolatedAdminEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, role: 'CADET' }, identifier: seniorFixture.regimentalNumber, env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, role: 'DRILL_INSTRUCTOR' }, identifier: seniorFixture.email, env: stagingRenderEnv }), false);
}

async function runControllerTests(): Promise<void> {
  const password = 'ValidSynthetic!Password#2026';
  const passwordHash = await bcrypt.hash(password, 4);

  const ordinarySenior = {
    ...seniorFixture,
    id: 'ord-senior-id',
    fullName: 'Real Senior Cadet',
    email: 'real.senior@aitpune.edu.in',
    regimentalNumber: 'MH2024SDA0001',
    collegeRollNumber: '24001',
    platoonName: 'Alpha',
    enrollmentDetails: 'Real enrollment',
  };
  const ordinaryPlatoonSenior = {
    ...platoonSeniorFixture,
    id: 'ord-ps-id',
    fullName: 'Real Platoon Senior',
    email: 'real.ps@aitpune.edu.in',
    regimentalNumber: 'MH2024SDA0002',
    collegeRollNumber: '24002',
    platoonName: 'Bravo',
    enrollmentDetails: null,
  };
  const ordinaryAdmin = {
    ...isolatedAdminFixture,
    id: 'ord-admin-id',
    fullName: 'Real ANO Officer',
    email: 'real.ano@aitpune.edu.in',
    regimentalNumber: 'ANO-001',
    collegeRollNumber: 'STAFF-001',
    platoonName: 'HQ',
    enrollmentDetails: null,
  };
  const ordinaryCadet = {
    id: 'ord-cadet-id',
    fullName: 'Ordinary Cadet',
    regimentalNumber: 'MH2025SDA0010',
    collegeRollNumber: '25010',
    email: 'cadet@aitpune.edu.in',
    phone: '+919999999999',
    year: 'First Year',
    branch: 'COMP',
    platoonName: 'Alpha',
    role: 'CADET',
    status: 'ACTIVE',
    profilePhotoUrl: null,
    enrollmentDetails: null,
    emailVerified: true,
    mobileVerified: true,
  };

  const dbUsers: any[] = [
    seniorFixture,
    platoonSeniorFixture,
    isolatedAdminFixture,
    ordinarySenior,
    ordinaryPlatoonSenior,
    ordinaryAdmin,
    ordinaryCadet,
  ].map((u) => ({ ...u, passwordHash }));

  const auditActions: string[] = [];
  let auditLogReads = 0;
  const createdSessions: any[] = [];
  const otpCalls: string[] = [];

  const fakePrisma: any = {
    user: {
      findFirst: async ({ where }: any) => {
        const clauses = where?.OR || [];
        for (const clause of clauses) {
          const match = dbUsers.find((u) => {
            if (clause.email?.equals) return u.email.toLowerCase() === String(clause.email.equals).toLowerCase();
            if (clause.regimentalNumber?.equals) return u.regimentalNumber.toLowerCase() === String(clause.regimentalNumber.equals).toLowerCase();
            if (clause.collegeRollNumber?.equals) return u.collegeRollNumber.toLowerCase() === String(clause.collegeRollNumber.equals).toLowerCase();
            return false;
          });
          if (match) return { ...match };
        }
        return null;
      },
      findUnique: async ({ where }: any) => {
        const user = dbUsers.find((candidate) => candidate.id === where.id);
        return user ? { ...user } : null;
      },
      count: async () => 7,
    },
    authSession: {
      findFirst: async ({ where }: any) => ({ id: where.id, userId: where.userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null }),
      create: async ({ data }: any) => {
        const row = { id: `session-${createdSessions.length + 1}`, ...data };
        createdSessions.push(row);
        return row;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        auditActions.push(data.action);
        return data;
      },
      findMany: async () => { auditLogReads += 1; return [{ actorName: 'must not be exposed', details: 'private record' }]; },
    },
    leave: { count: async () => 2 },
    camp: { count: async () => 3 },
    event: { count: async () => 4 },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(fakePrisma),
  };

  const originalLoad = Module._load;
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === '../db') return { prisma: fakePrisma };
    if (request === '../services/mail.service') {
      return { sendOtpEmail: async () => ({ success: true }) };
    }
    if (request === '../services/attendanceNotification.service') {
      return {
        normalizePhoneNumber: (p: string) => ({ isValid: true, normalized: p }),
        sendOtpSmsWithResult: async () => ({ success: true, provider: 'FAST2SMS' }),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  const otpControllerPath = require.resolve('../controllers/otpAuth.controller');
  const authControllerPath = require.resolve('../controllers/auth.controller');
  delete require.cache[otpControllerPath];
  delete require.cache[authControllerPath];

  const otpCtrl = require('../controllers/otpAuth.controller');
  const originalStartLoginOtp = otpCtrl.startLoginOtp;
  otpCtrl.startLoginOtp = async (_req: any, user: any, res: any) => {
    otpCalls.push(`${user.role}:${user.regimentalNumber}`);
    res.status(200).json({ success: true, otpRequired: true, challengeId: `otp-${otpCalls.length}` });
  };

  const { login } = require('../controllers/auth.controller') as typeof import('../controllers/auth.controller');
  Module._load = originalLoad;

  function mockRes() {
    const cookies: Record<string, any> = {};
    return {
      statusCode: 200,
      body: undefined as any,
      cookies,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { this.body = payload; return this; },
      cookie(name: string, value: string, opts: any) { cookies[name] = { value, opts }; return this; },
    };
  }

  let reqIdx = 0;
  async function invokeLogin(identifier: string, candidatePassword: string) {
    reqIdx += 1;
    const req: any = {
      body: { identifier, password: candidatePassword },
      ip: `10.0.0.${reqIdx}`,
      socket: { remoteAddress: `10.0.0.${reqIdx}` },
    };
    const res = mockRes();
    await login(req, res as any);
    return res;
  }

  const savedEnv = { ...process.env };
  try {
    process.env.JWT_SECRET = 'synthetic-unit-test-jwt-secret-0123456789abcdef';
    process.env.OTP_SECRET = 'synthetic-unit-test-otp-secret-0123456789abcdef';

    // 1. Isolated ADMIN_ANO succeeds password-only when isolated env flags are set
    Object.assign(process.env, isolatedAdminEnv);
    const adminBadPw = await invokeLogin(ISOLATED_ADMIN_TEST_CONSTANTS.username, 'WrongPassword!123');
    assert.equal(adminBadPw.statusCode, 401);
    assert.equal(otpCalls.length, 0);
    assert.equal(createdSessions.length, 0);

    const adminOk = await invokeLogin(ISOLATED_ADMIN_TEST_CONSTANTS.username, password);
    assert.equal(adminOk.statusCode, 200);
    assert.equal(adminOk.body.success, true);
    assert.equal(adminOk.body.otpRequired, undefined);
    assert.ok(adminOk.body.token);
    assert.equal(adminOk.body.user.role, 'ADMIN_ANO');
    assert.equal((jwt.verify(adminOk.body.token, process.env.JWT_SECRET) as any).role, 'ADMIN_ANO');
    assert.equal(otpCalls.length, 0);
    assert.equal(createdSessions.length, 1);
    assert.equal(auditActions[auditActions.length - 1], 'AUTH_SYNTHETIC_PASSWORD_ONLY_LOGIN_SUCCEEDED');

    // Ordinary ADMIN_ANO in the very same isolated backend STILL requires OTP (even if broad exemption flag is set!)
    process.env.NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED = 'true';
    const ordAdminRes = await invokeLogin(ordinaryAdmin.email, password);
    assert.equal(ordAdminRes.statusCode, 200);
    assert.equal(ordAdminRes.body.otpRequired, true);
    assert.equal(ordAdminRes.body.token, undefined);
    assert.equal(createdSessions.length, 1);
    assert.deepEqual(otpCalls, ['ADMIN_ANO:ANO-001']);

    // 2. Staging SENIOR & PLATOON_SENIOR succeed password-only on pinned Render staging
    otpCalls.length = 0;
    delete process.env.NCC_ISOLATED_ADMIN_BACKEND;
    Object.assign(process.env, stagingRenderEnv);

    const seniorWrongPw = await invokeLogin('senior.test', 'WrongPassword!123');
    assert.equal(seniorWrongPw.statusCode, 401);
    assert.equal(otpCalls.length, 0);

    const seniorOk = await invokeLogin('senior.test', password);
    assert.equal(seniorOk.statusCode, 200);
    assert.equal(seniorOk.body.otpRequired, undefined);
    assert.equal(seniorOk.body.user.role, 'SENIOR');
    assert.ok(seniorOk.body.token);
    assert.ok(seniorOk.cookies.ncc_token);

    const psWrongPw = await invokeLogin('platoon.senior.test', 'WrongPassword!123');
    assert.equal(psWrongPw.statusCode, 401);
    assert.equal(otpCalls.length, 0);

    const psOk = await invokeLogin('platoon.senior.test', password);
    assert.equal(psOk.statusCode, 200);
    assert.equal(psOk.body.otpRequired, undefined);
    assert.equal(psOk.body.user.role, 'PLATOON_SENIOR');
    assert.ok(psOk.body.token);

    // Ordinary users + cadets STILL require OTP even when staging password-only + legacy exemption flags are set
    const ordSeniorRes = await invokeLogin(ordinarySenior.email, password);
    assert.equal(ordSeniorRes.body.otpRequired, true);
    assert.equal(ordSeniorRes.body.token, undefined);

    const ordPsRes = await invokeLogin(ordinaryPlatoonSenior.regimentalNumber, password);
    assert.equal(ordPsRes.body.otpRequired, true);
    assert.equal(ordPsRes.body.token, undefined);

    const ordCadetRes = await invokeLogin(ordinaryCadet.regimentalNumber, password);
    assert.equal(ordCadetRes.body.otpRequired, true);
    assert.equal(ordCadetRes.body.token, undefined);

    const ordinaryAdminStagingRes = await invokeLogin(ordinaryAdmin.email, password);
    assert.equal(ordinaryAdminStagingRes.body.otpRequired, true);
    assert.equal(ordinaryAdminStagingRes.body.token, undefined);

    // The exact restricted staging Admin is password-only; ordinary Admin remains OTP protected.
    const isolatedIndex = dbUsers.findIndex((candidate) => candidate.id === isolatedAdminFixture.id);
    dbUsers.splice(isolatedIndex, 1);
    dbUsers.push({ ...stagingReadOnlyAdminFixture, passwordHash });
    const adminOnStagingRes = await invokeLogin('admin.ano.test', password);
    assert.equal(adminOnStagingRes.statusCode, 200);
    assert.equal(adminOnStagingRes.body.otpRequired, undefined);
    assert.equal(adminOnStagingRes.body.user.role, 'ADMIN_ANO');
    assert.ok(adminOnStagingRes.body.token);
    assert.equal(otpCalls.length, 4);

    const authMiddlewarePath = require.resolve('../middleware/auth.middleware');
    delete require.cache[authMiddlewarePath];
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === '../db') return { prisma: fakePrisma };
      return originalLoad.call(this, request, parent, isMain);
    };
    const { authenticateToken } = require('../middleware/auth.middleware');
    Module._load = originalLoad;
    async function authorizeAdminPath(method: string, originalUrl: string) {
      const req: any = { method, originalUrl, headers: { authorization: `Bearer ${adminOnStagingRes.body.token}` }, cookies: {} };
      const res = mockRes();
      let nextCalled = false;
      await authenticateToken(req, res, () => { nextCalled = true; });
      return { req, res, nextCalled };
    }
    const dashboardAuth = await authorizeAdminPath('GET', '/api/admin/dashboard');
    assert.equal(dashboardAuth.nextCalled, true);
    const listAuth = await authorizeAdminPath('GET', '/api/admin/users?role=CADET');
    assert.equal(listAuth.res.statusCode, 403);
    assert.equal(listAuth.nextCalled, false);
    const reviewAuth = await authorizeAdminPath('GET', '/api/admin/pending-reviews');
    assert.equal(reviewAuth.res.statusCode, 403);
    assert.equal(reviewAuth.nextCalled, false);
    const auditAuth = await authorizeAdminPath('GET', '/api/admin/audit-logs');
    assert.equal(auditAuth.res.statusCode, 403);
    assert.equal(auditAuth.nextCalled, false);
    const mutationAuth = await authorizeAdminPath('PATCH', '/api/admin/users/real-cadet/status');
    assert.equal(mutationAuth.res.statusCode, 403);
    assert.equal(mutationAuth.nextCalled, false);
    const assignmentMutationAuth = await authorizeAdminPath('POST', '/api/admin/assignments/senior');
    assert.equal(assignmentMutationAuth.res.statusCode, 403);
    assert.equal(assignmentMutationAuth.nextCalled, false);

    const adminControllerPath = require.resolve('../controllers/admin.controller');
    delete require.cache[adminControllerPath];
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === '../db') return { prisma: fakePrisma };
      return originalLoad.call(this, request, parent, isMain);
    };
    const { getAdminDashboardSummary } = require('../controllers/admin.controller');
    Module._load = originalLoad;
    const summaryRes = mockRes();
    await getAdminDashboardSummary({ user: stagingReadOnlyAdminFixture } as any, summaryRes as any);
    assert.equal(summaryRes.statusCode, 200);
    assert.equal(summaryRes.body.summary.restrictedReadOnlyAccount, true);
    assert.deepEqual(summaryRes.body.summary.recentAuditLogs, []);
    assert.equal(typeof summaryRes.body.summary.totalCadets, 'number');
    assert.ok(!JSON.stringify(summaryRes.body).match(/fullName|email|regimentalNumber|collegeRollNumber|phone|details/i));
    assert.equal(auditLogReads, 0);

    // A reserved Admin identity stays blocked if a fixture marker is tampered with; it must not fall through to OTP/global Admin access.
    const stagingAdminIndex = dbUsers.findIndex((candidate) => candidate.id === stagingReadOnlyAdminFixture.id);
    dbUsers[stagingAdminIndex] = { ...dbUsers[stagingAdminIndex], enrollmentDetails: 'changed fixture marker' };
    const tamperedDashboardAuth = await authorizeAdminPath('GET', '/api/admin/dashboard');
    assert.equal(tamperedDashboardAuth.res.statusCode, 403);
    assert.equal(tamperedDashboardAuth.nextCalled, false);
    const tamperedAdminLogin = await invokeLogin('admin.ano.test', password);
    assert.equal(tamperedAdminLogin.statusCode, 403);
    assert.equal(tamperedAdminLogin.body.token, undefined);
    assert.equal(otpCalls.length, 4);
    dbUsers[stagingAdminIndex] = { ...stagingReadOnlyAdminFixture, passwordHash };

    // 3. Production Render service NEVER skips OTP even for synthetic accounts
    otpCalls.length = 0;
    process.env.RENDER_SERVICE_ID = 'srv-prod-real';
    process.env.RENDER_SERVICE_NAME = 'ait-ncc';
    process.env.RENDER_EXTERNAL_URL = 'https://ait-ncc.onrender.com';
    const seniorProdRes = await invokeLogin('senior.test', password);
    assert.equal(seniorProdRes.body.otpRequired, true);
    assert.equal(seniorProdRes.body.token, undefined);
    const adminProdRes = await invokeLogin('admin.ano.test', password);
    assert.equal(adminProdRes.statusCode, 403);
    assert.equal(adminProdRes.body.token, undefined);
    assert.deepEqual(otpCalls, ['SENIOR:senior.test']);
  } finally {
    otpCtrl.startLoginOtp = originalStartLoginOtp;
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  }
}

async function main() {
  await runPolicyTests();
  await runControllerTests();
  console.log('PASS synthetic password-only login policy & controller regression tests');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
