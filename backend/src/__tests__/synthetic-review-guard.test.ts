import assert from 'node:assert/strict';
import {
  isRestrictedStagingAdminRequestAllowed,
  isSyntheticStagingReviewAccount,
  scopeAdminDashboardForRestrictedTestAccount,
  STAGING_OFFICER_TEST_CONSTANTS,
  STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS,
} from '../services/syntheticTestAuthPolicy';

const syntheticSenior = {
  role: 'SENIOR', status: 'ACTIVE',
  fullName: STAGING_OFFICER_TEST_CONSTANTS.seniorFullName,
  regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorRegimentalNumber,
  collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.seniorCollegeRollNumber,
  email: STAGING_OFFICER_TEST_CONSTANTS.seniorEmail,
  platoonName: STAGING_OFFICER_TEST_CONSTANTS.platoonName,
  enrollmentDetails: STAGING_OFFICER_TEST_CONSTANTS.enrollmentDetails,
};
const syntheticPlatoonSenior = {
  ...syntheticSenior,
  role: 'PLATOON_SENIOR',
  fullName: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorFullName,
  regimentalNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorUsername,
  collegeRollNumber: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorCollegeRollNumber,
  email: STAGING_OFFICER_TEST_CONSTANTS.platoonSeniorEmail,
};
const syntheticAdmin = {
  role: 'ADMIN_ANO', status: 'ACTIVE',
  fullName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.fullName,
  regimentalNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.regimentalNumber,
  collegeRollNumber: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.collegeRollNumber,
  email: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.email,
  platoonName: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.platoonName,
  enrollmentDetails: STAGING_READ_ONLY_ADMIN_TEST_CONSTANTS.enrollmentDetails,
};

assert.equal(isSyntheticStagingReviewAccount(syntheticSenior), true);
assert.equal(isSyntheticStagingReviewAccount(syntheticPlatoonSenior), true);
assert.equal(isSyntheticStagingReviewAccount(syntheticAdmin), true);
assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/auth/me'), true);
assert.equal(isRestrictedStagingAdminRequestAllowed('GET', '/api/admin/dashboard'), true);
for (const path of ['/api/reviews/pending', '/api/admin/users', '/api/admin/dashboard/export', '/api/auth/sessions']) {
  assert.equal(isRestrictedStagingAdminRequestAllowed('GET', path), false, `${path} must not be available to synthetic Admin.`);
}
for (const path of ['/api/auth/me', '/api/admin/dashboard', '/api/admin/users']) {
  assert.equal(isRestrictedStagingAdminRequestAllowed('POST', path), false, `${path} mutation must not be available to synthetic Admin.`);
}

const dashboard = { totalCadets: 12, activeCadets: 8, recentAuditLogs: [{ actorName: 'real officer', details: 'private' }] };
const restricted = scopeAdminDashboardForRestrictedTestAccount(dashboard, true);
assert.deepEqual(restricted.recentAuditLogs, [], 'Synthetic Admin must not receive audit-log details.');
assert.deepEqual(scopeAdminDashboardForRestrictedTestAccount(dashboard, false), dashboard, 'Official Admin dashboard retains existing overview behavior.');

console.log('[PASS] Synthetic staff identities are restricted from real application-review access.');
console.log('[PASS] Synthetic Admin read-only route allowlist and aggregate-only dashboard scope are enforced.');
