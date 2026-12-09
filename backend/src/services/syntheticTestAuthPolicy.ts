export type SyntheticPasswordOnlyEnvironment = Readonly<Record<string, string | undefined>>;

export interface SyntheticPasswordOnlyCandidate {
  role: string;
  status: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  email: string;
  platoonName: string;
  enrollmentDetails?: string | null;
}

export interface SyntheticPasswordOnlyEvaluation {
  allowed: boolean;
  scope?: 'isolated-admin' | 'staging-officers' | 'staging-readonly-admin';
  reason: string;
}

export const STAGING_OFFICER_TEST_CONSTANTS = Object.freeze({
  renderServiceId: 'srv-dc2j1eec6qcc73f6i8t0',
  renderServiceName: 'ait-ncc-backend-staging',
  renderExternalUrl: 'https://ait-ncc-backend-staging.onrender.com',
  platoonName: 'TEST-PHASE44-OFFICERS',
  enrollmentDetails: 'Synthetic officer-panel scope fixture; no real cadet data.',
  seniorUsername: 'senior.test',
  seniorEmail: 'senior.test@ncc.local.test',
  seniorFullName: 'TEST Phase 4.4 Officer Senior',
  seniorRegimentalNumber: 'senior.test',
  seniorCollegeRollNumber: 'TEST-P44O-ROLL-SEN-0001',
  platoonSeniorUsername: 'platoon.senior.test',
  platoonSeniorEmail: 'platoon.senior.test@ncc.local.test',
  platoonSeniorFullName: 'TEST Phase 4.4 Officer Platoon Senior',
  platoonSeniorCollegeRollNumber: 'TEST-P44O-ROLL-PS-0001',
});

export const STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS = Object.freeze({
  username: 'admin.ano.test',
  regimentalNumber: 'admin.ano.test',
  email: 'admin.ano.test@ncc.local.test',
  fullName: 'TEST Phase 4.4 Staging Read-only Admin ANO',
  collegeRollNumber: 'TEST-P44-ROLL-ADMIN-STG-0001',
  platoonName: 'TEST-PHASE44-READONLY-ADMIN',
  enrollmentDetails: 'Synthetic staging read-only ADMIN_ANO fixture; no real cadet data.',
});

export const ISOLATED_ADMIN_TEST_CONSTANTS = Object.freeze({
  username: 'admin.ano.local.test',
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

export function isPinnedStagingRenderRuntime(env: SyntheticPasswordOnlyEnvironment): boolean {
  return (
    env.NODE_ENV === 'production' &&
    env.RENDER === 'true' &&
    env.RENDER_SERVICE_ID === STAGING_OFFICER_TEST_CONSTANTS.renderServiceId &&
    env.RENDER_SERVICE_NAME === STAGING_OFFICER_TEST_CONSTANTS.renderServiceName &&
    env.RENDER_GIT_BRANCH === 'ncc-backend-staging' &&
    env.RENDER_EXTERNAL_URL === STAGING_OFFICER_TEST_CONSTANTS.renderExternalUrl &&
    env.IS_PULL_REQUEST === 'false' &&
    env.NCC_SYNTHETIC_PASSWORD_ONLY_EXPECTED_SERVICE_ID === STAGING_OFFICER_TEST_CONSTANTS.renderServiceId
  );
}

export function isRestrictedStagingAdminCandidate(user: SyntheticPasswordOnlyCandidate): boolean {
  return user.role === 'ADMIN_ANO' &&
    user.fullName === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.fullName &&
    user.regimentalNumber.trim().toLowerCase() === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.username &&
    user.collegeRollNumber === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber &&
    user.email.trim().toLowerCase() === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email &&
    user.platoonName === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName &&
    user.enrollmentDetails === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.enrollmentDetails;
}

/** Reserve any account carrying a unique staging Admin identifier so marker edits cannot remove its restrictions. */
export function hasRestrictedStagingAdminIdentity(user: SyntheticPasswordOnlyCandidate): boolean {
  const regimentalNumber = String(user.regimentalNumber ?? '').trim().toLowerCase();
  const email = String(user.email ?? '').trim().toLowerCase();
  const collegeRollNumber = String(user.collegeRollNumber ?? '');
  return user.role === 'ADMIN_ANO' && (
    regimentalNumber === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.username ||
    email === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email ||
    collegeRollNumber === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber
  );
}

/**
 * Synthetic staging reviewers must never receive real application data, even
 * though production Senior and Platoon Senior accounts share the initial queue.
 * A reserved unique identifier is sufficient to keep a fixture restricted if
 * another profile marker is later edited.
 */
export function isSyntheticStagingReviewAccount(user: SyntheticPasswordOnlyCandidate): boolean {
  if (hasRestrictedStagingAdminIdentity(user)) return true;

  const email = String(user.email ?? '').trim().toLowerCase();
  const regimentalNumber = String(user.regimentalNumber ?? '').trim().toLowerCase();
  const collegeRollNumber = String(user.collegeRollNumber ?? '').trim().toUpperCase();

  if (user.role === 'SENIOR') {
    return regimentalNumber === STAGING_OFFICER_TEST_CONSTANTS.seniorUsername ||
      email === STAGING_OFFICER_TEST_CONSTANTS.seniorEmail ||
      collegeRollNumber === STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber;
  }

  if (user.role === 'PLATOON_SENIOR') {
    return regimentalNumber === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername ||
      email === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorEmail ||
      collegeRollNumber === STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorCollegeRollNumber;
  }

  return false;
}

/** Only the aggregate admin dashboard and the account's own identity may be read by the staging fixture. */
export function isRestrictedStagingAdminRequestAllowed(method: string, originalUrl: string): boolean {
  let pathname: string;
  try { pathname = new URL(originalUrl, 'http://ncc.internal').pathname.replace(/\/+$/, '') || '/'; }
  catch { return false; }
  return method.toUpperCase() === 'GET' &&
    (pathname === '/api/auth/me' || pathname === '/api/admin/dashboard');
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
 * Narrow allowlist gating password-only login for exact staging synthetic staff and the isolated local Admin fixture.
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
    const matchesStagingAdminFixture =
      normalizedIdentifier === STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.username &&
      isRestrictedStagingAdminCandidate(user);
    if (pinnedStagingRender && matchesStagingAdminFixture) {
      return { allowed: true, scope: 'staging-readonly-admin', reason: 'APPROVED_STAGING_READ_ONLY_ADMIN_FIXTURE' };
    }

    const matchesIsolatedAdminFixture =
      normalizedIdentifier === ISOLATED_ADMIN_TEST_CONSTANTS.username &&
      normalizedRegimentalNumber === ISOLATED_ADMIN_TEST_CONSTANTS.username &&
      user.fullName === ISOLATED_ADMIN_TEST_CONSTANTS.fullName &&
      user.collegeRollNumber === ISOLATED_ADMIN_TEST_CONSTANTS.collegeRollNumber &&
      user.platoonName === ISOLATED_ADMIN_TEST_CONSTANTS.platoonName &&
      user.enrollmentDetails === ISOLATED_ADMIN_TEST_CONSTANTS.enrollmentDetails &&
      normalizedEmail.endsWith('@ncc.local.test');

    return localNonProd && !pinnedStagingRender && env.NCC_ISOLATED_ADMIN_BACKEND === 'true' && matchesIsolatedAdminFixture
      ? { allowed: true, scope: 'isolated-admin', reason: 'APPROVED_ISOLATED_ADMIN_FIXTURE' }
      : { allowed: false, reason: pinnedStagingRender ? 'STAGING_ADMIN_FIXTURE_MISMATCH' : 'ISOLATED_ADMIN_RUNTIME_REQUIRED' };
  }

  if (env.NCC_ISOLATED_ADMIN_BACKEND === 'true') {
    return { allowed: false, reason: 'STAGING_OFFICER_WRONG_RUNTIME' };
  }

  if (user.role === 'SENIOR') {
    const matchesSeniorFixture =
      normalizedIdentifier === STAGING_OFFICER_TEST_CONSTANTS.seniorUsername &&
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

/** Prevent synthetic read-only Admin fixtures from receiving detailed audit entries. */
export function scopeAdminDashboardForRestrictedTestAccount<T extends { recentAuditLogs?: unknown[] }>(
  summary: T,
  restricted: boolean,
): T {
  return restricted ? { ...summary, recentAuditLogs: [] } : summary;
}
