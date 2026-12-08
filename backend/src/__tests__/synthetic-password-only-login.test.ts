import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  evaluateSyntheticPasswordOnlyLogin,
  ISOLATED_ADMIN_TEST_CONSTANTS,
  isSyntheticPasswordOnlyLoginAllowed,
  STAGING_OFFICER_TEST_CONSTANTS,
} from '../services/syntheticTestAuthPolicy';

const Module = require('node:module');

const stagingRenderEnv = {
  NODE_ENV: 'production',
  RENDER: 'true',
  RENDER_SERVICE_ID: STAGING_OFFICER_TEST_CONSTANTS.renderServiceId,
  RENDER_SERVICE_NAME: STAGING_OFFICER_TEST_CONSTANTS.renderServiceName,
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
  email: 'admin.ano.test@ncc.local.test',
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

async function runPolicyTests(): Promise<void> {
  // Approved synthetic officers on local non-prod and pinned Render staging
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: { NODE_ENV: 'test', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }), true);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'SYEDABRAR190507@GMAIL.COM', env: stagingRenderEnv }), true);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: stagingRenderEnv }), true);

  // Approved isolated Admin ANO strictly inside isolated local runtime only
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: isolatedAdminEnv }), true);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: stagingRenderEnv }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { NODE_ENV: 'development', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { ...isolatedAdminEnv, NODE_ENV: 'production' } }).allowed, false);

  // Staging officers rejected in isolated admin runtime
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: isolatedAdminEnv }).allowed, false);
  assert.equal(evaluateSyntheticPasswordOnlyLogin({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: isolatedAdminEnv }).allowed, false);

  // Production and unpinned hosts always fail closed
  const prodRenderEnv = {
    ...stagingRenderEnv,
    RENDER_SERVICE_ID: 'srv-production-123',
    RENDER_SERVICE_NAME: 'ait-ncc',
    RENDER_EXTERNAL_URL: 'https://ait-ncc.onrender.com',
  };
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: prodRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: prodRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: { NODE_ENV: 'production', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: { NODE_ENV: 'test', VERCEL: '1', NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED: 'true' } }), false);

  // Legacy broad exemption flag does NOT enable password-only login for anyone
  const legacyBroadOnlyEnv = { NODE_ENV: 'test', NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED: 'true' };
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: seniorFixture, identifier: 'syedabrar190507@gmail.com', env: legacyBroadOnlyEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: 'platoon.senior.test', env: legacyBroadOnlyEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: isolatedAdminFixture, identifier: 'admin.ano.test', env: { ...legacyBroadOnlyEnv, NCC_ISOLATED_ADMIN_BACKEND: 'true' } }), false);

  // Identifier mismatch / impersonation / non-ACTIVE / non-allowlisted roles fail closed
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: platoonSeniorFixture, identifier: platoonSeniorFixture.collegeRollNumber, env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, status: 'HOLD' }, identifier: 'syedabrar190507@gmail.com', env: stagingRenderEnv }), false);
  assert.equal(isSyntheticPasswordOnlyLoginAllowed({ user: { ...seniorFixture, platoonName: 'Alpha' }, identifier: 'syedabrar190507@gmail.com', env: stagingRenderEnv }), false);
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

  const dbUsers = [
    seniorFixture,
    platoonSeniorFixture,
    isolatedAdminFixture,
    ordinarySenior,
    ordinaryPlatoonSenior,
    ordinaryAdmin,
    ordinaryCadet,
  ].map((u) => ({ ...u, passwordHash }));

  const auditActions: string[] = [];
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
    },
    authSession: {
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
    },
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
    const adminBadPw = await invokeLogin('admin.ano.test', 'WrongPassword!123');
    assert.equal(adminBadPw.statusCode, 401);
    assert.equal(otpCalls.length, 0);
    assert.equal(createdSessions.length, 0);

    const adminOk = await invokeLogin('admin.ano.test', password);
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

    const seniorWrongPw = await invokeLogin('syedabrar190507@gmail.com', 'WrongPassword!123');
    assert.equal(seniorWrongPw.statusCode, 401);
    assert.equal(otpCalls.length, 0);

    const seniorOk = await invokeLogin('syedabrar190507@gmail.com', password);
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

    // ADMIN_ANO on pinned staging Render STILL hits OTP / is denied password-only login
    const adminOnStagingRes = await invokeLogin('admin.ano.test', password);
    assert.equal(adminOnStagingRes.body.otpRequired, true);
    assert.equal(adminOnStagingRes.body.token, undefined);
    assert.equal(otpCalls.length, 4);

    // 3. Production Render service NEVER skips OTP even for synthetic accounts
    otpCalls.length = 0;
    process.env.RENDER_SERVICE_ID = 'srv-prod-real';
    process.env.RENDER_SERVICE_NAME = 'ait-ncc';
    process.env.RENDER_EXTERNAL_URL = 'https://ait-ncc.onrender.com';
    const seniorProdRes = await invokeLogin('syedabrar190507@gmail.com', password);
    assert.equal(seniorProdRes.body.otpRequired, true);
    assert.equal(seniorProdRes.body.token, undefined);
    assert.deepEqual(otpCalls, ['SENIOR:TEST-P44O-SEN-0001']);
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
