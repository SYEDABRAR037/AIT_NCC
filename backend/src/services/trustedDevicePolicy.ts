import crypto from 'node:crypto';
import { Role } from '@prisma/client';
import { stagingEmailDiagnosticIdentity } from '../stagingEmailDiagnosticPolicy';

export type TrustedDeviceEnvironment = Readonly<Record<string, string | undefined>>;

export const DEFAULT_TRUSTED_DEVICE_TTL_HOURS = 72;
export const MAX_TRUSTED_DEVICE_TTL_HOURS = 168;

const ALLOWED_ROLES = new Set<Role>([Role.ADMIN_ANO, Role.PLATOON_SENIOR, Role.SENIOR]);

/**
 * Default immutable staging user ID -> expected role allowlist.
 * Can be overridden in tests via TRUSTED_DEVICE_ALLOWED_ACCOUNTS ("uuid:ROLE,uuid:ROLE").
 */
export const DEFAULT_STAGING_TRUSTED_ACCOUNTS: Readonly<Record<string, Role>> = Object.freeze({
  '077a5d47-2427-405b-aa0d-a18c579c1ff8': Role.ADMIN_ANO,
  '074f4e83-63c6-4fff-89b0-45b9e0653bfa': Role.PLATOON_SENIOR,
  '11379478-63b5-43ae-9936-37ab6d3453d0': Role.SENIOR,
});

const PLACEHOLDER_RE = /[<>]|placeholder|replace[_ -]?|generate[_ -]?|set[_ -]?me|your[_ -]/i;

/**
 * Strict server-side staging identity validation.
 * - Disabled by default unless NCC_STAGING_TRUSTED_DEVICE_ENABLED === 'true'.
 * - Production (NODE_ENV === 'production' without exact Render staging identity) can NEVER activate this feature.
 * - Requires a dedicated 32+ char TRUSTED_DEVICE_SECRET distinct from JWT_SECRET and OTP_SECRET.
 */
export function isStagingEnvironmentVerified(env: TrustedDeviceEnvironment = process.env): boolean {
  if (env.RENDER === 'true') {
    return (
      env.NODE_ENV === 'production' &&
      env.RENDER_SERVICE_ID === stagingEmailDiagnosticIdentity.serviceId &&
      env.RENDER_SERVICE_NAME === 'ait-ncc-backend-staging' &&
      env.RENDER_GIT_BRANCH === stagingEmailDiagnosticIdentity.branch &&
      env.RENDER_EXTERNAL_URL === stagingEmailDiagnosticIdentity.externalUrl &&
      env.IS_PULL_REQUEST === 'false'
    );
  }
  // Non-Render environments: NEVER allow activation when NODE_ENV === 'production'
  return env.NODE_ENV !== 'production';
}

export function isTrustedDeviceFeatureEnabled(env: TrustedDeviceEnvironment = process.env): boolean {
  if (env.NCC_STAGING_TRUSTED_DEVICE_ENABLED !== 'true') return false;

  const secret = env.TRUSTED_DEVICE_SECRET?.trim() || '';
  if (secret.length < 32 || PLACEHOLDER_RE.test(secret)) return false;

  const sameAsOtherSecret = [env.JWT_SECRET, env.OTP_SECRET].some(
    (other) => Boolean(other) && other === secret
  );
  if (sameAsOtherSecret) return false;

  return isStagingEnvironmentVerified(env);
}

/**
 * Strictly server-side, staging-only login OTP exemption for the three
 * allowlisted institutional panel accounts (exact immutable userId + Role).
 * Disabled by default; re-enable OTP anytime by unsetting
 * NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED. Never activates in production.
 */
export function isLoginOtpExemptForStagingAccount(
  user: { id: string; role: Role; status?: string },
  env: TrustedDeviceEnvironment = process.env
): boolean {
  if (env.NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED !== 'true') return false;
  if (!isStagingEnvironmentVerified(env)) return false;
  if (!ALLOWED_ROLES.has(user.role)) return false;
  if (user.status && user.status !== 'ACTIVE' && user.status !== 'APPROVED') return false;

  const allowlist = getTrustedDeviceAllowedAccounts(env);
  const expectedRole = allowlist.get(user.id);
  return Boolean(expectedRole && expectedRole === user.role);
}

export function getTrustedDeviceAllowedAccounts(env: TrustedDeviceEnvironment = process.env): ReadonlyMap<string, Role> {
  const raw = env.TRUSTED_DEVICE_ALLOWED_ACCOUNTS?.trim();
  const map = new Map<string, Role>();
  if (!raw) {
    for (const [id, role] of Object.entries(DEFAULT_STAGING_TRUSTED_ACCOUNTS)) {
      map.set(id, role);
    }
    return map;
  }

  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [id, roleRaw] = trimmed.split(':').map((s) => s.trim());
    if (!id || !roleRaw) continue;
    if (!ALLOWED_ROLES.has(roleRaw as Role)) continue;
    map.set(id, roleRaw as Role);
  }
  return map;
}

export function isAccountEligibleForTrustedDevice(
  user: { id: string; role: Role; status?: string },
  env: TrustedDeviceEnvironment = process.env
): boolean {
  if (!isTrustedDeviceFeatureEnabled(env)) return false;
  if (!ALLOWED_ROLES.has(user.role)) return false;
  if (user.status && user.status !== 'ACTIVE' && user.status !== 'APPROVED') return false;

  const allowlist = getTrustedDeviceAllowedAccounts(env);
  const expectedRole = allowlist.get(user.id);
  return Boolean(expectedRole && expectedRole === user.role);
}

export function getTrustedDeviceTtlMs(env: TrustedDeviceEnvironment = process.env): number {
  const parsed = Number(env.TRUSTED_DEVICE_TTL_HOURS);
  const hours =
    Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_TRUSTED_DEVICE_TTL_HOURS
      ? parsed
      : DEFAULT_TRUSTED_DEVICE_TTL_HOURS;
  return Math.floor(hours * 60 * 60 * 1000);
}

export function generateTrustedDeviceToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashTrustedDeviceToken(
  rawToken: string,
  env: TrustedDeviceEnvironment = process.env
): string | null {
  if (!isTrustedDeviceFeatureEnabled(env)) return null;
  const secret = env.TRUSTED_DEVICE_SECRET?.trim();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(rawToken).digest('hex');
}

export function getTrustedDeviceCookieName(userId: string): string {
  const shortId = crypto.createHash('sha256').update(userId).digest('hex').slice(0, 12);
  return `ncc_td_${shortId}`;
}

export function getTrustedDeviceCookieOptions(
  ttlMs: number,
  env: TrustedDeviceEnvironment = process.env
) {
  const isHttps = env.NODE_ENV === 'production' || (env.PUBLIC_APP_URL || '').startsWith('https://');
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    path: '/api/auth',
    maxAge: ttlMs,
  };
}

export function getTrustedDeviceClearCookieOptions(env: TrustedDeviceEnvironment = process.env) {
  const isHttps = env.NODE_ENV === 'production' || (env.PUBLIC_APP_URL || '').startsWith('https://');
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    path: '/api/auth',
  };
}

export function deriveDeviceLabel(userAgent?: string | string[]): string {
  const ua = (Array.isArray(userAgent) ? userAgent[0] : userAgent || '').trim();
  if (!ua) return 'Staging Browser';
  return ua.slice(0, 120);
}
