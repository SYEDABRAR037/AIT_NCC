import { Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { OtpPurpose } from '@prisma/client';
import { prisma } from '../db';
import { normalizePhoneNumber, sendOtpSmsWithResult } from '../services/attendanceNotification.service';
import { sendOtpEmail } from '../services/mail.service';
import { ProcessLocalRateLimitStore } from '../services/rateLimitStore';
import { isLoginAccountStatusEligible } from '../services/loginEligibility';

const TTL_MS = 60_000;
const PROOF_TTL_MS = 15 * 60_000;
const RESEND_WAIT_MS = 30_000;
const requestBuckets = new ProcessLocalRateLimitStore(10_000);

export const getOtpSecret = (): string => process.env.OTP_SECRET || '';

// Deterministic shared transition cutoff timestamp parsed from environment.
// Does NOT use per-instance boot times (Date.now()) to prevent rolling-deployment divergence.
// If set, unexpired legacy challenges created before this cutoff can verify using JWT_SECRET during rollout overlap.
// If unset, legacy fallback is disabled (pure OTP_SECRET mode).
export const getOtpTransitionCutoff = (): Date | null => {
  const raw = process.env.OTP_TRANSITION_CUTOFF;
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(raw)) return null;
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? null : parsed;
};

export const hashOtp = (id: string, otp: string, secretKey: string): string =>
  crypto.createHmac('sha256', secretKey).update(`${id}:${otp}`).digest('hex');

export const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex'); const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

export const verifyChallengeCode = (
  challenge: { id: string; otpHash: string | null; createdAt: Date; expiresAt: Date; sendCount: number },
  candidateOtp: string
): boolean => {
  if (!challenge.otpHash || !/^\d{6}$/.test(candidateOtp)) {
    return false;
  }

  // 1. New-code challenge path: explicitly prefixed with v2:
  // Must verify exclusively with OTP_SECRET; zero fallback to JWT_SECRET.
  if (challenge.otpHash.startsWith('v2:')) {
    const rawHash = challenge.otpHash.slice(3);
    const otpSecret = getOtpSecret();
    return Boolean(otpSecret) && safeEqual(rawHash, hashOtp(challenge.id, candidateOtp, otpSecret));
  }

  // 2. Bounded legacy compatibility path:
  // Strictly applies to raw legacy hashes without v2: prefix (demonstrably 64 hex chars).
  // Applies to both original legacy challenges and legacy challenges resent by an old instance, provided:
  // - The hash is in raw 64-hex format
  // - The challenge was created before the shared transition cutoff (createdAt < transitionCutoff)
  // - The challenge remains within its valid unexpired window (expiresAt > now)
  // - JWT_SECRET is configured in the environment
  const transitionCutoff = getOtpTransitionCutoff();
  const isLegacyRawHash = /^[0-9a-f]{64}$/i.test(challenge.otpHash);
  if (
    isLegacyRawHash &&
    transitionCutoff !== null &&
    challenge.createdAt < transitionCutoff &&
    challenge.expiresAt.getTime() > Date.now() &&
    process.env.JWT_SECRET
  ) {
    if (safeEqual(challenge.otpHash, hashOtp(challenge.id, candidateOtp, process.env.JWT_SECRET))) {
      return true;
    }
  }

  return false;
};
const limited = async (req: Request, res: Response, key: string, max = 8): Promise<boolean> => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const result = await requestBuckets.consume(`${key}:${ip}`, max, 10 * 60_000);
  if (!result.limited) return false;
  res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
  res.status(429).json({ success: false, message: 'Too many attempts. Please try again later.' });
  return true;
};
const maskEmail = (value: string) => {
  const [name, domain] = value.split('@');
  return name && domain ? `${name[0]}${'*'.repeat(Math.max(2, Math.min(name.length - 1, 8)))}@${domain}` : 'your email';
};
const maskPhone = (value: string) => `${value.slice(0, 3)}••••••${value.slice(-2)}`;
const issueOtp = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

type OtpDeliveryOutcome = { success: boolean; failure?: string };

const dispatch = async (destination: string, channel: 'email' | 'mobile', otp: string, name: string, purpose: 'registration' | 'login'): Promise<OtpDeliveryOutcome> => {
  if (channel === 'email') {
    try {
      const result = await sendOtpEmail({ recipientEmail: destination, cadetName: name, otp, purpose });
      return { success: result.success, failure: result.success ? undefined : 'PROVIDER_REJECTED' };
    } catch {
      return { success: false, failure: 'PROVIDER_REJECTED' };
    }
  }
  return sendOtpSmsWithResult(destination, `NCC AIT Pune ${purpose === 'login' ? 'login' : 'mobile verification'} OTP: ${otp}. Valid for 60 seconds. Do not share this code.`);
};

const createChallenge = async (purpose: OtpPurpose, destination: string, channel: 'email' | 'mobile', userId?: string, name = 'Cadet', rememberMe = false) => {
  const otpSecret = getOtpSecret();
  if (!otpSecret) throw new Error('OTP_SECRET_MISSING');
  const code = issueOtp();
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + TTL_MS);
  const challenge = await prisma.otpChallenge.create({
    data: { id, purpose, destination, userId, rememberMe, otpHash: `v2:${hashOtp(id, code, otpSecret)}`, expiresAt },
  });
  let deliveryFailure = 'PROVIDER_REJECTED';
  try {
    const delivery = await dispatch(destination, channel, code, name, purpose === 'LOGIN' ? 'login' : 'registration');
    if (!delivery.success) deliveryFailure = delivery.failure || deliveryFailure;
    if (delivery.success) return { challenge, channel };
  } catch {
    // Provider details are deliberately kept out of the API response.
  }
  try {
    await prisma.otpChallenge.delete({ where: { id: challenge.id } });
  } catch {
    await prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { otpHash: null, consumedAt: new Date() } });
  }
  const error = new Error('OTP_DELIVERY_FAILED') as Error & { channel?: 'email' | 'mobile'; deliveryFailure?: string };
  error.channel = channel;
  error.deliveryFailure = deliveryFailure;
  throw error;
};

export const requestRegistrationOtp = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'reg-otp-request')) return;
    // Public registration uses email proof only.
    if (req.body.channel === 'mobile') {
      res.status(400).json({ success: false, message: 'Email verification is required for registration.' });
      return;
    }
    await prisma.otpChallenge.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } } });
    if (!getOtpSecret()) { res.status(503).json({ success: false, message: 'Verification is temporarily unavailable.' }); return; }
    const raw = String(req.body.destination || '').trim();
    const destination = raw.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination)) { res.status(400).json({ success: false, message: 'Enter a valid email address.' }); return; }
    const existing = await prisma.user.findFirst({ where: { email: { equals: destination, mode: 'insensitive' } }, select: { id: true } });
    if (existing) { res.status(409).json({ success: false, message: 'This email is already registered.' }); return; }
    const count = await prisma.otpChallenge.count({ where: { destination, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } });
    if (count >= 5) { res.status(429).json({ success: false, message: 'Too many codes requested. Please try again later.' }); return; }
    const purpose = OtpPurpose.REGISTRATION_EMAIL;
    await prisma.otpChallenge.updateMany({ where: { purpose, destination, consumedAt: null }, data: { otpHash: null, consumedAt: new Date() } });
    const { challenge } = await createChallenge(purpose, destination, 'email', undefined, String(req.body.name || 'Cadet'));
    const now = new Date();
    res.json({ success: true, challengeId: challenge.id, destination: maskEmail(destination), expiresAt: challenge.expiresAt, serverNow: now });
  } catch (error: any) {
    const deliveryFailed = error?.message === 'OTP_DELIVERY_FAILED';
    const message = deliveryFailed
      ? 'We could not deliver the email verification code. Please try again later.'
      : 'Unable to start verification.';
    res.status(deliveryFailed ? 503 : 500).json({ success: false, message });
  }
};

export const resendAuthOtp = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'auth-otp-resend', 10)) return;
    const challenge = await prisma.otpChallenge.findUnique({ where: { id: String(req.body.challengeId || '') } });
    if (!challenge || challenge.consumedAt || ![OtpPurpose.LOGIN, OtpPurpose.REGISTRATION_EMAIL, OtpPurpose.REGISTRATION_MOBILE].includes(challenge.purpose)) {
      res.status(400).json({ success: false, message: 'Verification has expired. Start again.' }); return;
    }
    if (challenge.purpose === OtpPurpose.REGISTRATION_MOBILE) {
      res.status(400).json({ success: false, message: 'Email verification is required for registration.' });
      return;
    }
    let deliveryName = String(req.body.name || 'Cadet');
    if (challenge.purpose === OtpPurpose.LOGIN) {
      const user = challenge.userId
        ? await prisma.user.findUnique({ where: { id: challenge.userId }, select: { fullName: true, email: true, emailVerified: true, role: true, status: true } })
        : null;
      const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
      const emailIsEligible = Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        && (user?.emailVerified || (user?.role && user.role !== 'CADET')));
      if (!user || !isLoginAccountStatusEligible(user.role, user.status) || !emailIsEligible || challenge.destination.toLowerCase() !== email) {
        // Retire legacy SMS or stale-address login challenges. They must not be
        // resendable or redeemable after the email-only login policy is active.
        await prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { otpHash: null, consumedAt: new Date() } });
        res.status(400).json({ success: false, message: 'Login verification has expired. Sign in again.' });
        return;
      }
      deliveryName = user.fullName;
    }
    if (Date.now() - challenge.lastSentAt.getTime() < RESEND_WAIT_MS) { res.status(429).json({ success: false, message: 'Please wait before requesting another code.' }); return; }
    if (challenge.sendCount >= 5) { res.status(429).json({ success: false, message: 'Too many codes requested. Start verification again later.' }); return; }
    const count = await prisma.otpChallenge.count({ where: { destination: challenge.destination, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } });
    if (count >= 5) { res.status(429).json({ success: false, message: 'Too many codes requested. Please try again later.' }); return; }
    const otpSecret = getOtpSecret();
    if (!otpSecret) { res.status(503).json({ success: false, message: 'Verification is temporarily unavailable.' }); return; }
    const code = issueOtp(); const expiresAt = new Date(Date.now() + TTL_MS);
    const reserved = await prisma.otpChallenge.updateMany({ where: { id: challenge.id, lastSentAt: challenge.lastSentAt, sendCount: { lt: 5 }, consumedAt: null }, data: { otpHash: `v2:${hashOtp(challenge.id, code, otpSecret)}`, expiresAt, verifiedAt: null, proofExpiresAt: null, attemptCount: 0, sendCount: { increment: 1 }, lastSentAt: new Date() } });
    if (reserved.count !== 1) { res.status(429).json({ success: false, message: 'Please wait before requesting another code.' }); return; }
    const delivery = await dispatch(challenge.destination, 'email', code, deliveryName, challenge.purpose === OtpPurpose.LOGIN ? 'login' : 'registration');
    if (!delivery.success) {
      await prisma.otpChallenge.update({ where: { id: challenge.id }, data: { otpHash: null } });
      res.status(503).json({ success: false, message: 'We could not deliver the email verification code. Please try again later.' });
      return;
    }
    const now = new Date(); res.json({ success: true, challengeId: challenge.id, expiresAt, serverNow: now });
  } catch { res.status(500).json({ success: false, message: 'Unable to resend OTP.' }); }
};

export const verifyRegistrationOtp = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'auth-otp-verify', 30)) return;
    if (req.body.channel !== 'email') {
      res.status(400).json({ success: false, message: 'Email verification is required for registration.' });
      return;
    }
    const challenge = await prisma.otpChallenge.findUnique({ where: { id: String(req.body.challengeId || '') } });
    const expectedPurpose = OtpPurpose.REGISTRATION_EMAIL;
    if (!challenge || challenge.purpose !== expectedPurpose || challenge.consumedAt || !challenge.otpHash || challenge.expiresAt.getTime() <= Date.now()) { res.status(400).json({ success: false, message: 'This code has expired. Request a new one.' }); return; }
    if (challenge.attemptCount >= 5) { res.status(429).json({ success: false, message: 'Too many incorrect attempts. Request a new code.' }); return; }
    const valid = verifyChallengeCode(challenge, String(req.body.otp || ''));
    if (!valid) { await prisma.otpChallenge.updateMany({ where: { id: challenge.id, attemptCount: { lt: 5 }, consumedAt: null }, data: { attemptCount: { increment: 1 } } }); res.status(400).json({ success: false, message: 'The code is incorrect.' }); return; }
    const verifiedAt = new Date();
    const updated = await prisma.otpChallenge.updateMany({ where: { id: challenge.id, otpHash: challenge.otpHash, attemptCount: { lt: 5 }, consumedAt: null, expiresAt: { gt: verifiedAt } }, data: { otpHash: null, verifiedAt, proofExpiresAt: new Date(verifiedAt.getTime() + PROOF_TTL_MS) } });
    if (updated.count !== 1) { res.status(400).json({ success: false, message: 'This code has expired. Request a new one.' }); return; }
    res.json({ success: true, verified: true });
  } catch { res.status(500).json({ success: false, message: 'Unable to verify code.' }); }
};

export const verifyLoginOtp = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'login-otp-verify', 30)) return;
    const id = String(req.body.challengeId || '');
    const challenge = await prisma.otpChallenge.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            regimentalNumber: true,
            collegeRollNumber: true,
            email: true,
            emailVerified: true,
            phone: true,
            year: true,
            branch: true,
            platoonName: true,
            role: true,
            status: true,
            profilePhotoUrl: true,
          },
        },
      },
    });
    if (!challenge || challenge.purpose !== OtpPurpose.LOGIN || challenge.consumedAt || !challenge.otpHash || challenge.expiresAt.getTime() <= Date.now() || !challenge.user || !isLoginAccountStatusEligible(challenge.user.role, challenge.user.status)) { res.status(400).json({ success: false, message: 'This login code has expired. Sign in again.' }); return; }
    const registeredEmail = typeof challenge.user.email === 'string' ? challenge.user.email.trim().toLowerCase() : '';
    const isOfficer = challenge.user.role !== 'CADET';
    if (!registeredEmail || challenge.destination.trim().toLowerCase() !== registeredEmail || (!isOfficer && !challenge.user.emailVerified)) {
      await prisma.otpChallenge.updateMany({ where: { id, consumedAt: null }, data: { otpHash: null, consumedAt: new Date() } });
      res.status(400).json({ success: false, message: 'This login code has expired. Sign in again.' });
      return;
    }
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) { res.status(503).json({ success: false, message: 'Login is temporarily unavailable.' }); return; }
    if (challenge.attemptCount >= 5) { res.status(429).json({ success: false, message: 'Too many incorrect attempts. Sign in again to request a new code.' }); return; }
    const valid = verifyChallengeCode(challenge, String(req.body.otp || ''));
    if (!valid) { await prisma.otpChallenge.updateMany({ where: { id, attemptCount: { lt: 5 }, consumedAt: null }, data: { attemptCount: { increment: 1 } } }); res.status(400).json({ success: false, message: 'The code is incorrect.' }); return; }
    await issueAuthenticatedLoginSession(challenge.user, challenge.rememberMe, res, {
      auditAction: 'AUTH_LOGIN_SUCCEEDED',
      beforeCreateSession: async (tx) => {
        const consumed = await tx.otpChallenge.updateMany({
          where: { id, attemptCount: { lt: 5 }, consumedAt: null, otpHash: challenge.otpHash, expiresAt: { gt: new Date() } },
          data: { otpHash: null, consumedAt: new Date() },
        });
        if (consumed.count !== 1) throw new Error('LOGIN_OTP_ALREADY_CONSUMED');
      },
    });
  } catch (error: any) {
    if (error?.message === 'LOGIN_OTP_ALREADY_CONSUMED') { res.status(400).json({ success: false, message: 'This login code has expired. Sign in again.' }); return; }
    console.error('[AUTH_FAILURE] Login OTP session/audit transaction failed.');
    res.status(503).json({ success: false, message: 'Login could not be completed. Please request a new code and try again.' });
  }
};

export interface SessionIssuedUser {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  email: string;
  phone: string | null;
  year: string;
  branch: string;
  platoonName: string;
  role: string;
  status: string;
  profilePhotoUrl: string | null;
}

/**
 * Issues a signed AuthSession JWT and HTTP cookie using the same contract for OTP-verified
 * and allowlisted synthetic password-only logins.
 */
export const issueAuthenticatedLoginSession = async (
  user: SessionIssuedUser,
  rememberMe: boolean,
  res: Response,
  options?: { auditAction?: string; beforeCreateSession?: (tx: any) => Promise<void> }
): Promise<boolean> => {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    res.status(503).json({ success: false, message: 'Login is temporarily unavailable.' });
    return false;
  }

  const sessionDurationMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + sessionDurationMs);
  const session = await prisma.$transaction(async (tx) => {
    if (options?.beforeCreateSession) {
      await options.beforeCreateSession(tx);
    }
    const created = await tx.authSession.create({ data: { userId: user.id, expiresAt } });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        actorName: user.fullName,
        action: options?.auditAction || 'AUTH_LOGIN_SUCCEEDED',
        targetType: 'AUTH_SESSION',
        targetId: created.id,
      },
    });
    return created;
  });

  const token = jwt.sign(
    { userId: user.id, role: user.role, status: user.status, sid: session.id },
    jwtSecret,
    { expiresIn: Math.floor(sessionDurationMs / 1000) }
  );
  const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const };
  res.cookie('ncc_token', token, rememberMe ? { ...cookieOptions, maxAge: sessionDurationMs } : cookieOptions);
  res.json({
    success: true,
    message: 'Authentication successful.',
    token,
    user: {
      id: user.id,
      fullName: user.fullName,
      regimentalNumber: user.regimentalNumber,
      collegeRollNumber: user.collegeRollNumber,
      email: user.email,
      phone: user.phone,
      year: user.year,
      branch: user.branch,
      platoonName: user.platoonName,
      role: user.role,
      status: user.status,
      profilePhotoUrl: user.profilePhotoUrl,
    },
  });
  return true;
};

export const startLoginOtp = async (req: Request, user: { id: string; fullName: string; email: string; emailVerified: boolean; phone: string | null; mobileVerified: boolean; role?: string; status?: string }, res: Response): Promise<void> => {
  if (!isLoginAccountStatusEligible(user.role, user.status)) { res.status(403).json({ success: false, message: 'Your account is not eligible to sign in.' }); return; }
  if (await limited(req, res, 'login-otp-request', 5)) return;
  if (!getOtpSecret()) { res.status(503).json({ success: false, message: 'Login verification is temporarily unavailable.' }); return; }
  // Officers provisioned by ANO may not have gone through self-registration OTP, so their
  // emailVerified flag may be false. Trust the email for non-CADET roles. (DEF-01)
  const isOfficer = user.role && user.role !== 'CADET';
  const destination = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  const useEmail = Boolean(destination && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination) && (user.emailVerified || isOfficer));
  if (!useEmail) { res.status(403).json({ success: false, message: 'No verified email address on record. Contact the NCC administration to update your account.' }); return; }

  // Check the email destination limit before invalidating an existing challenge.
  const recentCount = await prisma.otpChallenge.count({ where: { purpose: OtpPurpose.LOGIN, destination, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } });
  if (recentCount >= 5) {
    res.status(429).json({ success: false, message: 'Too many login codes requested. Please try again later.' });
    return;
  }

  await prisma.otpChallenge.updateMany({ where: { purpose: OtpPurpose.LOGIN, userId: user.id, consumedAt: null }, data: { otpHash: null, consumedAt: new Date() } });
  try {
    const { challenge } = await createChallenge(OtpPurpose.LOGIN, destination, 'email', user.id, user.fullName, req.body?.rememberMe === true);
    const now = new Date();
    res.json({ success: true, otpRequired: true, challengeId: challenge.id, destination: maskEmail(destination), expiresAt: challenge.expiresAt, serverNow: now });
  } catch (error: any) {
    if (error?.message !== 'OTP_DELIVERY_FAILED') throw error;
    res.status(503).json({ success: false, message: 'Unable to deliver a login verification code. Please try again later or contact NCC administration.' });
  }
};

/**
 * Request an email verification OTP for an existing unverified account
 * (e.g. bulk-imported cadets whose emailVerified is false).
 * Never marks an email verified without proving inbox ownership via OTP.
 */
export const requestCadetEmailVerification = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'email-verify-request', 5)) return;
    if (!getOtpSecret()) { res.status(503).json({ success: false, message: 'Email verification is temporarily unavailable.' }); return; }

    const identifier = String(req.body.identifier || req.body.regimentalNumber || '').trim();
    const emailInput = String(req.body.email || '').trim().toLowerCase();
    if (!identifier || !emailInput || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput)) {
      res.status(400).json({ success: false, message: 'Provide both your regimental number and registered email address.' });
      return;
    }

    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { regimentalNumber: { equals: identifier, mode: 'insensitive' } },
          { collegeRollNumber: { equals: identifier, mode: 'insensitive' } },
          { email: { equals: identifier, mode: 'insensitive' } },
        ],
      },
      select: { id: true, fullName: true, email: true, emailVerified: true, status: true },
    });

    if (!user || user.email.trim().toLowerCase() !== emailInput || user.emailVerified) {
      res.status(400).json({ success: false, message: 'No pending email verification found for the supplied details.' });
      return;
    }

    const recentCount = await prisma.otpChallenge.count({
      where: { destination: emailInput, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } },
    });
    if (recentCount >= 5) {
      res.status(429).json({ success: false, message: 'Too many verification codes requested. Please try again later.' });
      return;
    }

    await prisma.otpChallenge.updateMany({
      where: { purpose: OtpPurpose.REGISTRATION_EMAIL, destination: emailInput, consumedAt: null },
      data: { otpHash: null, consumedAt: new Date() },
    });

    const { challenge } = await createChallenge(OtpPurpose.REGISTRATION_EMAIL, emailInput, 'email', user.id, user.fullName);
    res.json({
      success: true,
      challengeId: challenge.id,
      destination: maskEmail(emailInput),
      expiresAt: challenge.expiresAt,
      serverNow: new Date(),
    });
  } catch (error: any) {
    const deliveryFailed = error?.message === 'OTP_DELIVERY_FAILED';
    res.status(deliveryFailed ? 503 : 500).json({
      success: false,
      message: deliveryFailed
        ? 'We could not deliver the verification email. Please try again later.'
        : 'Unable to start email verification.',
    });
  }
};

/**
 * Confirm email verification OTP and mark the bound user's emailVerified=true.
 */
export const confirmCadetEmailVerification = async (req: Request, res: Response): Promise<void> => {
  try {
    if (await limited(req, res, 'email-verify-confirm', 30)) return;
    const id = String(req.body.challengeId || '').trim();
    const otp = String(req.body.otp || '').trim();
    if (!id || !/^\d{6}$/.test(otp)) {
      res.status(400).json({ success: false, message: 'Provide a valid challengeId and 6-digit OTP.' });
      return;
    }

    const challenge = await prisma.otpChallenge.findUnique({ where: { id } });
    if (
      !challenge
      || challenge.purpose !== OtpPurpose.REGISTRATION_EMAIL
      || !challenge.userId
      || challenge.consumedAt
      || !challenge.otpHash
      || challenge.expiresAt.getTime() <= Date.now()
    ) {
      res.status(400).json({ success: false, message: 'This verification code has expired. Request a new one.' });
      return;
    }

    if (challenge.attemptCount >= 5) {
      res.status(429).json({ success: false, message: 'Too many incorrect attempts. Request a new code.' });
      return;
    }

    if (!verifyChallengeCode(challenge, otp)) {
      await prisma.otpChallenge.updateMany({
        where: { id: challenge.id, attemptCount: { lt: 5 }, consumedAt: null },
        data: { attemptCount: { increment: 1 } },
      });
      res.status(400).json({ success: false, message: 'The verification code is incorrect.' });
      return;
    }

    const now = new Date();
    const boundUserId = challenge.userId;
    await prisma.$transaction(async (tx) => {
      const consumed = await tx.otpChallenge.updateMany({
        where: { id: challenge.id, otpHash: challenge.otpHash, attemptCount: { lt: 5 }, consumedAt: null, expiresAt: { gt: now } },
        data: { otpHash: null, verifiedAt: now, consumedAt: now },
      });
      if (consumed.count !== 1) throw new Error('EMAIL_VERIFY_OTP_CONSUMED');

      await tx.user.update({
        where: { id: boundUserId },
        data: { emailVerified: true },
      });

      await tx.auditLog.create({
        data: {
          actorId: boundUserId,
          actorName: 'Self-Service Email Verification',
          action: 'EMAIL_VERIFIED_BY_OTP',
          targetType: 'USER',
          targetId: boundUserId,
          details: `Verified email ${maskEmail(challenge.destination)} via 6-digit OTP challenge.`,
        },
      });
    });

    res.json({ success: true, emailVerified: true, message: 'Email verified successfully. You may now sign in.' });
  } catch (error: any) {
    if (error?.message === 'EMAIL_VERIFY_OTP_CONSUMED') {
      res.status(400).json({ success: false, message: 'This verification code has expired. Request a new one.' });
      return;
    }
    res.status(500).json({ success: false, message: 'Unable to confirm email verification.' });
  }
};
