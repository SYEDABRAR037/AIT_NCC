export type SyntheticPasswordOnlyEnvironment = Readonly<Record<string, string | undefined>>;

export interface SyntheticPasswordOnlyCandidate {
  role: string;
  status: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  email: string;
  platoonName: string;
  enrollmentDetails: string | null;
}

export interface SyntheticPasswordOnlyEvaluation {
  allowed: boolean;
  scope?: 'isolated-admin' | 'staging-officers';
  reason: string;
}

export const STAGING_OFFICER_TEST_CONSTANTS = Object.freeze({
  renderServiceId: 'srv-dc2j1eec6qcc73f6i8t0',
  renderServiceName: 'ait-ncc-backend-staging',
  renderExternalUrl: 'https://ait-ncc-backend-staging.onrender.com',
  platoonName: 'TEST-PHASE44-OFFICERS',
  enrollmentDetails: 'Synthetic officer-panel scope fixture; no real cadet data.',
  seniorEmail: 'syedabrar190507@gmail.com',
  seniorFullName: 'TEST Phase 4.4 Officer Senior',
  seniorRegimentalNumber: 'TEST-P44O-SEN-0001',
  seniorCollegeRollNumber: 'TEST-P44O-ROLL-SEN-0001',
  platoonSeniorUsername: 'platoon.senior.test',
  platoonSeniorFullName: 'TEST Phase 4.4 Officer Platoon Senior',
  platoonSeniorCollegeRollNumber: 'TEST-P44O-ROLL-PS-0001',
});

export const ISOLATED_ADMIN_TEST_CONSTANTS = Object.freeze({
  username: 'admin.ano.test',
  fullName: 'TEST Phase 4.4 Isolated Admin ANO',
  collegeRollNumber: 'TEST-P44-ROLL-ADMIN-0001',
  platoonName: 'TEST-PHASE44-ADMIN-ISO',
  enrollmentDetails: 'Isolated Phase 4.4 synthetic ADMIN_ANO test fixture.',
});

const UNAPPROVED_HOST_ENV_KEYS = [
  'VERCEL',
  'VERCEL_ENV',
  'NETLIFY',
  'CONTEXT',
  'RAILWAY_ENVIRONMENT',
  'FLY_APP_NAME',
] as const;

function hasAnyEnv(env: SyntheticPasswordOnlyEnvironment, keys: readonly string[]): boolean {
  return keys.some((key) => Boolean(env[key]?.trim()));
}

function isPinnedStagingRenderRuntime(env: SyntheticPasswordOnlyEnvironment): boolean {
  return (
    env.NODE_ENV === 'production' &&
    env.RENDER === 'true' &&
    env.RENDER_SERVICE_ID === STAGING_OFFICER_TEST_CONSTANTS.renderServiceId &&
    env.RENDER_SERVICE_NAME === STAGING_OFFICER_TEST_CONSTANTS.renderServiceName &&
    env.RENDER_EXTERNAL_URL === STAGING_OFFICER_TEST_CONSTANTS.renderExternalUrl &&
    env.IS_PULL_REQUEST !== 'true' &&
    env.NCC_SYNTHETIC_PASSWORD_ONLY_EXPECTED_SERVICE_ID === STAGING_OFFICER_TEST_CONSTANTS.renderServiceId
  );
}

function isLocalNonProductionRuntime(env: SyntheticPasswordOnlyEnvironment): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  return (
    !env.RENDER &&
    !env.RENDER_SERVICE_ID &&
    !env.RENDER_SERVICE_NAME &&
    !env.RENDER_EXTERNAL_URL &&
    !hasAnyEnv(env, UNAPPROVED_HOST_ENV_KEYS) &&
    (nodeEnv === 'development' || nodeEnv === 'test')
  );
}

/**
 * Narrow allowlist gating password-only login for three explicit synthetic test accounts.
 * Intentionally ignores NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED so no broad OTP bypass exists.
 */
export function evaluateSyntheticPasswordOnlyLogin(options: {
  user: SyntheticPasswordOnlyCandidate;
  identifier: string;
  env?: SyntheticPasswordOnlyEnvironment;
}): SyntheticPasswordOnlyEvaluation {
  const env = options.env ?? process.env;

  if (env.NCC_SYNTHETIC_PASSWORD_ONLY_LOGIN_ENABLED !== 'true') {
    return { allowed: false, reason: 'SYNTHETIC_PASSWORD_ONLY_DISABLED' };
  }

  if (hasAnyEnv(env, UNAPPROVED_HOST_ENV_KEYS)) {
    return { allowed: false, reason: 'UNAPPROVED_CLOUD_RUNTIME' };
  }

  if (env.RENDER && !isPinnedStagingRenderRuntime(env)) {
    return { allowed: false, reason: 'UNPINNED_RENDER_RUNTIME' };
  }

  const pinnedStagingRender = isPinnedStagingRenderRuntime(env);
  const localNonProd = isLocalNonProductionRuntime(env);
  if (!pinnedStagingRender && !localNonProd) {
    return { allowed: false, reason: 'PRODUCTION_RUNTIME_DENIED' };
  }

  const { user } = options;
  if (user.status !== 'ACTIVE') {
    return { allowed: false, reason: 'USER_NOT_ACTIVE' };
  }

  const normalizedIdentifier = options.identifier.trim().toLowerCase();
  const normalizedEmail = user.email.trim().toLowerCase();
  const normalizedRegimentalNumber = user.regimentalNumber.trim().toLowerCase();

  if (user.role === 'ADMIN_ANO') {
    if (!localNonProd || pinnedStagingRender || env.NCC_ISOLATED_ADMIN_BACKEND !== 'true') {
      return { allowed: false, reason: 'ISOLATED_ADMIN_RUNTIME_REQUIRED' };
    }
    const matchesAdminFixture =
      normalizedIdentifier === ISOLATED_ADMIN_TEST_CONSTANTS.username &&
      normalizedRegimentalNumber === ISOLATED_ADMIN_TEST_CONSTANTS.username &&
      user.fullName === ISOLATED_ADMIN_TEST_CONSTANTS.fullName &&
      user.collegeRollNumber === ISOLATED_ADMIN_TEST_CONSTANTS.collegeRollNumber &&
      user.platoonName === ISOLATED_ADMIN_TEST_CONSTANTS.platoonName &&
      user.enrollmentDetails === ISOLATED_ADMIN_TEST_CONSTANTS.enrollmentDetails &&
      normalizedEmail.endsWith('@ncc.local.test');

    return matchesAdminFixture
      ? { allowed: true, scope: 'isolated-admin', reason: 'APPROVED_ISOLATED_ADMIN_FIXTURE' }
      : { allowed: false, reason: 'ADMIN_FIXTURE_MISMATCH' };
  }

  if (env.NCC_ISOLATED_ADMIN_BACKEND === 'true') {
    return { allowed: false, reason: 'STAGING_OFFICER_WRONG_RUNTIME' };
  }

  if (user.role === 'SENIOR') {
    const matchesSeniorFixture =
      normalizedIdentifier === STAGING_OFFICER_TEST_CONSTANTS.seniorEmail &&
      normalizedEmail === STAGING_OFFICER_TEST_CONSTANTS.seniorEmail &&
      user.fullName === STAGING_OFFICER_TEST_CONSTANTS.seniorFullName &&
      user.regimentalNumber === STAGING_OFFICER_TEST_CONSTANTS.seniorRegimentalNumber &&
      user.collegeRollNumber === STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber &&
      user.platoonName === STAGING_OFFICER_TEST_CONSTANTS.platoonName &&
      user.enrollmentDetails === STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails;

    return matchesSeniorFixture
      ? { allowed: true, scope: 'staging-officers', reason: 'APPROVED_STAGING_SENIOR_FIXTURE' }
      : { allowed: false, reason: 'SENIOR_FIXTURE_MISMATCH' };
  }

  if (user.role === 'PLATOON_SENIOR') {
    const matchesPlatoonSeniorFixture =
      normalizedIdentifier === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername &&
      normalizedRegimentalNumber === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername &&
      user.fullName === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorFullName &&
      user.collegeRollNumber === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorCollegeRollNumber &&
      user.platoonName === STAGING_OFFICER_TEST_CONSTANTS.platoonName &&
      user.enrollmentDetails === STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails;

    return matchesPlatoonSeniorFixture
      ? { allowed: true, scope: 'staging-officers', reason: 'APPROVED_STAGING_PLATOON_SENIOR_FIXTURE' }
      : { allowed: false, reason: 'PLATOON_SENIOR_FIXTURE_MISMATCH' };
  }

  return { allowed: false, reason: 'ROLE_NOT_ALLOWLISTED' };
}

export function isSyntheticPasswordOnlyLoginAllowed(options: {
  user: SyntheticPasswordOnlyCandidate;
  identifier: string;
  env?: SyntheticPasswordOnlyEnvironment;
}): boolean {
  return evaluateSyntheticPasswordOnlyLogin(options).allowed;
}
