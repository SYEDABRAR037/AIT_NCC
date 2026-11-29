const LOGIN_ROLES = new Set([
  'ADMIN_ANO',
  'DRILL_INSTRUCTOR',
  'PLATOON_SENIOR',
  'SENIOR',
  'CADET',
]);

/** Fail-closed account status gate shared by password, OTP, and session checks. */
export function isLoginAccountStatusEligible(role: unknown, status: unknown): boolean {
  if (typeof role !== 'string' || !LOGIN_ROLES.has(role)) return false;
  if (role === 'CADET') return status === 'ACTIVE';
  return status === 'ACTIVE' || status === 'APPROVED';
}
