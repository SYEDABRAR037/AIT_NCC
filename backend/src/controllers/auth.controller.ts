import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { OtpPurpose } from '@prisma/client';
import { startLoginOtp } from './otpAuth.controller';
import { normalizePhoneNumber } from '../services/attendanceNotification.service';
import { ProcessLocalRateLimitStore } from '../services/rateLimitStore';
import { validatePassword } from '../services/passwordPolicy';
import {
  getTrustedDeviceClearCookieOptions,
  getTrustedDeviceCookieName,
  hashTrustedDeviceToken,
  isAccountEligibleForTrustedDevice,
  isLoginOtpExemptForStagingAccount,
} from '../services/trustedDevicePolicy';

const failedLoginAttempts = new ProcessLocalRateLimitStore(20_000);
const trustedDeviceMgmtLimiter = new ProcessLocalRateLimitStore(10_000);
const LOGIN_FAILURE_LIMIT = 10;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
// A process-random hash equalizes bcrypt work for nonexistent identifiers without a hardcoded password.
const dummyLoginHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12);

const loginIdentifierKey = (identifier: string): string =>
  `login:identifier:${crypto.createHash('sha256').update(identifier.toLowerCase()).digest('hex')}`;

export const recordLoginFailure = async (actorId?: string) => {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: actorId || 'UNKNOWN', actorName: actorId ? 'Account holder' : 'Unknown principal',
        action: 'AUTH_LOGIN_FAILED', targetType: 'AUTHENTICATION', targetId: actorId || null,
        // Do not persist the submitted identifier or a guessable hash of it.
        details: null,
      }
    });
  } catch {
    // Keep the audit failure visible without logging the submitted identifier or
    // provider/database error. The login handler returns a controlled 503.
    console.error('[SECURITY_AUDIT_FAILURE] Login failure audit could not be persisted.');
    throw Object.assign(new Error('Login failure audit unavailable'), { code: 'AUTH_AUDIT_UNAVAILABLE' });
  }
};

const rejectThrottledLogin = async (res: Response, key: string): Promise<boolean> => {
  // Atomically reserve a credential attempt before password verification. A shared
  // adapter must implement consume as one atomic check-and-increment operation.
  const result = await failedLoginAttempts.consume(key, LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS);
  if (!result.limited) return false;
  res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
  res.status(429).json({ success: false, message: 'Too many unsuccessful sign-in attempts. Please try again later.' });
  return true;
};

export const register = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      fullName,
      regimentalNumber,
      collegeRollNumber,
      email,
      phone,
      year,
      branch,
      platoon,
      enrollmentDetails,
      dateOfJoining,
      password,
      profilePhotoUrl,
      profilePhoto,
      emailChallengeId,
    } = req.body;

    // 1. Required Field Validation
    if (!fullName || !regimentalNumber || !collegeRollNumber || !email || !phone || !password) {
      res.status(400).json({
        success: false,
        message: 'Missing mandatory registration fields: Full Name, Regimental No, Roll No, Email, Mobile, Password.',
      });
      return;
    }
    const passwordCheck = validatePassword(password);
    if (!passwordCheck.valid) { res.status(400).json({ success: false, field: 'password', message: passwordCheck.message }); return; }

    const trimmedEmail = email.trim().toLowerCase();
    const trimmedRegimental = regimentalNumber.trim().toUpperCase();
    const trimmedRoll = collegeRollNumber.trim().toUpperCase();
    const normalizedPhone = normalizePhoneNumber(String(phone));
    if (!normalizedPhone.isValid || !emailChallengeId) {
      res.status(400).json({ success: false, message: 'A valid mobile number and verified email are required before submitting the application.' });
      return;
    }

    const now = new Date();
    const emailProof = await prisma.otpChallenge.findUnique({
      where: { id: String(emailChallengeId) },
    });

    if (!emailProof || emailProof.purpose !== OtpPurpose.REGISTRATION_EMAIL || emailProof.destination !== trimmedEmail || !emailProof.verifiedAt || !emailProof.proofExpiresAt || emailProof.proofExpiresAt <= now || emailProof.consumedAt) {
      res.status(400).json({ success: false, message: 'Email verification is required before submitting the application.' });
      return;
    }

    // 3. Strict Duplicate Detection (Phase 11 & 14)
    const existingEmail = await prisma.user.findFirst({
      where: { email: { equals: trimmedEmail, mode: 'insensitive' } },
    });
    if (existingEmail) {
      res.status(409).json({
        success: false,
        field: 'email',
        message: 'This email is already registered.',
      });
      return;
    }

    const existingRegimental = await prisma.user.findFirst({
      where: { regimentalNumber: { equals: trimmedRegimental, mode: 'insensitive' } },
    });
    if (existingRegimental) {
      res.status(409).json({
        success: false,
        field: 'regimentalNumber',
        message: 'This regimental number is already registered.',
      });
      return;
    }

    const existingRoll = await prisma.user.findFirst({
      where: { collegeRollNumber: { equals: trimmedRoll, mode: 'insensitive' } },
    });
    if (existingRoll) {
      res.status(409).json({
        success: false,
        field: 'collegeRollNumber',
        message: 'This college roll number is already registered.',
      });
      return;
    }

    // 4. Password Hashing
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(password, salt);

    // Profile photo normalization
    const finalProfilePhoto = profilePhotoUrl || profilePhoto || null;

    // 5. Atomic Registration Transaction (Phase 8 & 12)
    const [newUser] = await prisma.$transaction(async (tx) => {
      const emailConsumed = await tx.otpChallenge.updateMany({
        where: { id: emailProof.id, purpose: OtpPurpose.REGISTRATION_EMAIL, verifiedAt: { not: null }, proofExpiresAt: { gt: now }, consumedAt: null },
        data: { consumedAt: now },
      });
      if (emailConsumed.count !== 1) throw new Error('VERIFICATION_PROOF_INVALID');
      const user = await tx.user.create({
        data: {
          fullName: fullName.trim(),
          regimentalNumber: trimmedRegimental,
          collegeRollNumber: trimmedRoll,
          email: trimmedEmail,
          phone: normalizedPhone.normalized,
          mobileVerified: false,
          emailVerified: true,
          year: year || 'FE (1st Year)',
          branch: branch || 'Computer Engineering',
          platoonName: platoon || 'Senior Division',
          enrollmentDetails: enrollmentDetails ? enrollmentDetails.trim() : null,
          dateOfJoining: dateOfJoining ? new Date(dateOfJoining) : new Date(),
          profilePhotoUrl: finalProfilePhoto,
          passwordHash,
          role: 'CADET', // Strictly CADET for public enrollment
          status: 'UNDER_REVIEW', // Account enters multi-tier review queue
        },
      });

      return [user];
    });

    console.log(`[REGISTRATION] New cadet registered: ID ${newUser.id}`);

    res.status(201).json({
      success: true,
      message: 'Registration submitted successfully. Your application is under institutional review.',
      userId: newUser.id,
      status: newUser.status,
      biometricEnrolled: false,
      profilePhotoSaved: Boolean(newUser.profilePhotoUrl),
    });
  } catch (error: any) {
    if (error?.message === 'VERIFICATION_PROOF_INVALID') {
      res.status(400).json({ success: false, message: 'Email verification is required before submitting the application.' });
      return;
    }
    console.error('Registration error:', error);

    // Specific Prisma Unique Constraint Error mapping
    if (error?.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target)) {
        if (target.includes('email')) {
          res.status(409).json({ success: false, field: 'email', message: 'This email is already registered.' });
          return;
        }
        if (target.includes('regimentalNumber')) {
          res.status(409).json({ success: false, field: 'regimentalNumber', message: 'This regimental number is already registered.' });
          return;
        }
        if (target.includes('collegeRollNumber')) {
          res.status(409).json({ success: false, field: 'collegeRollNumber', message: 'This college roll number is already registered.' });
          return;
        }
      }
    }

    res.status(500).json({
      success: false,
      message: 'Registration could not be completed due to a server error. Please try again later.',
    });
  }
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const identifier = req.body.identifier ?? req.body.email;
    const password = req.body.password;

    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password || identifier.length > 256 || password.length > 1024) {
      res.status(400).json({
        success: false,
        message: 'Provide a valid regimental number or email and password.',
      });
      return;
    }

    const cleanIdentifier = identifier.trim();
    const identifierKey = loginIdentifierKey(cleanIdentifier);
    if (await rejectThrottledLogin(res, identifierKey)) return;

    // Query user by email, regimental number, or roll number with case-insensitivity (Phase 7)
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: cleanIdentifier, mode: 'insensitive' } },
          { regimentalNumber: { equals: cleanIdentifier, mode: 'insensitive' } },
          { collegeRollNumber: { equals: cleanIdentifier, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        fullName: true,
        regimentalNumber: true,
        collegeRollNumber: true,
        email: true,
        phone: true,
        year: true,
        branch: true,
        platoonName: true,
        role: true,
        status: true,
        profilePhotoUrl: true,
        passwordHash: true,
        emailVerified: true,
        mobileVerified: true,
      },
    });

    if (!user) {
      await bcrypt.compare(password, dummyLoginHash);
      await recordLoginFailure();
      res.status(401).json({
        success: false,
        message: 'Invalid institutional credentials.',
      });
      return;
    }

    const accountKey = `login:account:${user.id}`;
    if (await rejectThrottledLogin(res, accountKey)) return;

    // Verify Password Hash
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      await recordLoginFailure(user.id);
      res.status(401).json({
        success: false,
        message: 'Invalid institutional credentials.',
      });
      return;
    }

    await failedLoginAttempts.clear(identifierKey);
    await failedLoginAttempts.clear(accountKey);

    if (user.role === 'CADET') {
      // Cadets must use regimental number as the login identifier
      if (user.regimentalNumber.toLowerCase() !== cleanIdentifier.toLowerCase()) {
        res.status(401).json({ success: false, message: 'Use your regimental number to sign in.' });
        return;
      }
      if (user.status !== 'ACTIVE') {
        const statusMessage = user.status === 'UNDER_REVIEW' || user.status === 'ANO_REVIEW'
          ? 'Your registration is currently under review.'
          : user.status === 'REJECTED' ? 'Your registration has been rejected. Please contact the NCC administration.'
            : user.status === 'HOLD' || user.status === 'RETURNED' ? 'Your registration is on hold or needs correction.'
              : 'Your cadet account is not active.';
        res.status(403).json({ success: false, status: user.status, message: statusMessage });
        return;
      }
      // DEF-01: Cadet OTP challenge (unchanged)
      await startLoginOtp(req, user, res);
      return;
    }

    // ── Officer roles: ADMIN_ANO, SENIOR, PLATOON_SENIOR, DRILL_INSTRUCTOR ──
    // Status checks for officers
    if (user.status === 'UNDER_REVIEW' || user.status === 'ANO_REVIEW') {
      res.status(403).json({
        success: false,
        status: user.status,
        message: 'Your account is currently under review.',
      });
      return;
    }

    if (user.status === 'REJECTED') {
      res.status(403).json({
        success: false,
        status: 'REJECTED',
        message: 'Your account has been rejected. Please contact the NCC administration.',
      });
      return;
    }

    if (user.status === 'HOLD' || user.status === 'RETURNED') {
      res.status(403).json({
        success: false,
        status: user.status,
        message: 'Your account is on hold pending institutional review.',
      });
      return;
    }

    if (user.status === 'INACTIVE' || user.status === 'PASSED_OUT') {
      res.status(403).json({
        success: false,
        status: user.status,
        message: 'Your account is inactive.',
      });
      return;
    }

    // DEF-01: Officers normally require OTP before a session is granted.
    // Staging-only OTP exemption: strictly gated to the 3 allowlisted staging
    // panel accounts (exact immutable userId + role) when server-side
    // NCC_STAGING_LOGIN_OTP_EXEMPTION_ENABLED=true on verified staging.
    if (isLoginOtpExemptForStagingAccount(user)) {
      const jwtSecret = process.env.JWT_SECRET;
      if (!jwtSecret) {
        res.status(503).json({ success: false, message: 'Login is temporarily unavailable.' });
        return;
      }
      const rememberMe = req.body?.rememberMe === true;
      const sessionDurationMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
      const expiresAt = new Date(Date.now() + sessionDurationMs);
      const session = await prisma.$transaction(async (tx) => {
        const created = await tx.authSession.create({ data: { userId: user.id, expiresAt } });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            actorName: user.fullName,
            action: 'AUTH_STAGING_OTP_EXEMPT_LOGIN',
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
        otpExemptStaging: true,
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
      return;
    }

    // Staging-only trusted device: ONLY for allowlisted staging accounts (exact immutable
    // userId + role) when server-side staging policy is enabled and a valid, unexpired,
    // unrevoked HttpOnly trusted-device cookie is presented after password verification.
    if (isAccountEligibleForTrustedDevice(user)) {
      const cookieName = getTrustedDeviceCookieName(user.id);
      const rawTrustedToken = typeof req.cookies?.[cookieName] === 'string'
        ? req.cookies[cookieName]
        : '';
      const tokenHash = rawTrustedToken ? hashTrustedDeviceToken(rawTrustedToken) : null;
      if (tokenHash) {
        const now = new Date();
        const device = await prisma.trustedDevice.findUnique({
          where: { tokenHash },
          select: { id: true, userId: true, expiresAt: true, revokedAt: true },
        });
        if (device && device.userId === user.id && !device.revokedAt && device.expiresAt.getTime() > now.getTime()) {
          const jwtSecret = process.env.JWT_SECRET;
          if (!jwtSecret) {
            res.status(503).json({ success: false, message: 'Login is temporarily unavailable.' });
            return;
          }
          const rememberMe = req.body?.rememberMe === true;
          const sessionDurationMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
          const expiresAt = new Date(now.getTime() + sessionDurationMs);
          const session = await prisma.$transaction(async (tx) => {
            const touched = await tx.trustedDevice.updateMany({
              where: { id: device.id, userId: user.id, revokedAt: null, expiresAt: { gt: now } },
              data: { lastUsedAt: now },
            });
            if (touched.count !== 1) return null;
            const created = await tx.authSession.create({ data: { userId: user.id, expiresAt } });
            await tx.auditLog.create({
              data: {
                actorId: user.id,
                actorName: user.fullName,
                action: 'AUTH_TRUSTED_DEVICE_LOGIN',
                targetType: 'TRUSTED_DEVICE',
                targetId: device.id,
              },
            });
            return created;
          });
          if (session) {
            const token = jwt.sign(
              { userId: user.id, role: user.role, status: user.status, sid: session.id },
              jwtSecret,
              { expiresIn: Math.floor(sessionDurationMs / 1000) }
            );
            const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const };
            res.cookie('ncc_token', token, rememberMe ? { ...cookieOptions, maxAge: sessionDurationMs } : cookieOptions);
            res.json({
              success: true,
              trustedDeviceUsed: true,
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
            return;
          }
        }
      }
    }

    await startLoginOtp(req, user, res);
    return;
  } catch (error) {
    if ((error as { code?: string })?.code === 'AUTH_AUDIT_UNAVAILABLE') {
      res.status(503).json({
        success: false,
        message: 'Authentication is temporarily unavailable. Please try again.',
      });
      return;
    }
    console.error('Login error:', error);
    res.status(500).json({
      success: false,
      message: 'Institutional authentication error.',
    });
  }
};

export const getMe = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Unauthenticated' });
      return;
    }
    res.json({
      success: true,
      user: req.user,
    });
  } catch (error) {
    console.error('getMe error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve profile' });
  }
};

export const logout = async (req: Request, res: Response): Promise<void> => {
  const authHeader = req.headers.authorization;
  const tokens = [
    authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : undefined,
    req.cookies?.ncc_token,
  ].filter((token): token is string => Boolean(token));
  if (process.env.JWT_SECRET) {
    const revoked = new Set<string>();
    let revocationFailed = false;
    for (const token of tokens) {
      let decoded: { userId?: string; sid?: string };
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET) as { userId?: string; sid?: string };
      } catch {
        // Logout remains idempotent for expired or malformed tokens; the client still clears local state.
        continue;
      }
      if (!decoded.sid || !decoded.userId || revoked.has(decoded.sid)) continue;
      try {
        const didRevoke = await prisma.$transaction(async (tx) => {
          const changed = await tx.authSession.updateMany({
            where: { id: decoded.sid!, userId: decoded.userId!, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          if (changed.count === 1) {
            await tx.auditLog.create({
              data: {
                actorId: decoded.userId!, actorName: 'Authenticated account', action: 'AUTH_LOGOUT',
                targetType: 'AUTH_SESSION', targetId: decoded.sid!,
              }
            });
          }
          return changed.count === 1;
        });
        if (didRevoke) revoked.add(decoded.sid);
      } catch (error) {
        console.error('Logout session revocation/audit failed:', error);
        revocationFailed = true;
      }
    }
    res.clearCookie('ncc_token');
    if (revocationFailed) {
      res.status(503).json({ success: false, message: 'Logout could not be fully recorded. Please retry and sign in again after confirmation.' });
      return;
    }
  } else {
    res.clearCookie('ncc_token');
    res.status(503).json({ success: false, message: 'Logout service is unavailable. Please retry.' });
    return;
  }
  res.json({
    success: true,
    message: 'Institutional session terminated. Logged out successfully.',
  });
};

export const listMySessions = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const sessions = await prisma.authSession.findMany({
    where: { userId: req.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' }, take: 50,
    select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
  });
  res.json({ success: true, sessions: sessions.map((session) => ({ ...session, current: session.id === req.authSessionId })) });
};

export const revokeMySession = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const sessionId = String(req.params.sessionId || '');
  const changed = await prisma.$transaction(async (tx) => {
    const result = await tx.authSession.updateMany({ where: { id: sessionId, userId: req.user!.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (result.count === 1) await tx.auditLog.create({ data: { actorId: req.user!.id, actorName: req.user!.fullName, action: 'AUTH_SESSION_REVOKED', targetType: 'AUTH_SESSION', targetId: sessionId } });
    return result;
  });
  if (changed.count !== 1) { res.status(404).json({ success: false, message: 'Active session not found.' }); return; }
  res.json({ success: true, message: 'Session revoked.' });
};

export const revokeAllMySessions = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const now = new Date();
  const [revoked] = await prisma.$transaction([
    prisma.authSession.updateMany({ where: { userId: req.user.id, revokedAt: null, expiresAt: { gt: now } }, data: { revokedAt: now } }),
    prisma.otpChallenge.updateMany({ where: { userId: req.user.id, purpose: 'LOGIN', consumedAt: null }, data: { otpHash: null, consumedAt: now } }),
    prisma.auditLog.create({ data: { actorId: req.user.id, actorName: req.user.fullName, action: 'AUTH_SESSIONS_REVOKED_ALL', targetType: 'USER_ACCOUNT', targetId: req.user.id } }),
  ]);
  res.clearCookie('ncc_token');
  res.json({ success: true, revokedCount: revoked.count, message: 'All active sessions were revoked. Sign in again to continue.' });
};

export const changeMyPassword = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') { res.status(400).json({ success: false, message: 'Provide your current and new password.' }); return; }
  const passwordCheck = validatePassword(newPassword);
  if (!passwordCheck.valid) { res.status(400).json({ success: false, field: 'newPassword', message: passwordCheck.message }); return; }
  const account = await prisma.user.findUnique({ where: { id: req.user.id }, select: { passwordHash: true } });
  if (!account || !(await bcrypt.compare(currentPassword, account.passwordHash))) { res.status(401).json({ success: false, message: 'Current password is incorrect.' }); return; }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const now = new Date();
  await prisma.$transaction([
    prisma.user.update({ where: { id: req.user.id }, data: { passwordHash } }),
    prisma.authSession.updateMany({ where: { userId: req.user.id, revokedAt: null }, data: { revokedAt: now } }),
    prisma.trustedDevice.updateMany({ where: { userId: req.user.id, revokedAt: null }, data: { revokedAt: now } }),
    prisma.otpChallenge.updateMany({ where: { userId: req.user.id, purpose: 'LOGIN', consumedAt: null }, data: { otpHash: null, consumedAt: now } }),
    prisma.auditLog.create({ data: { actorId: req.user.id, actorName: req.user.fullName, action: 'PASSWORD_CHANGED', targetType: 'USER_ACCOUNT', targetId: req.user.id } }),
  ]);
  res.clearCookie('ncc_token');
  res.clearCookie(getTrustedDeviceCookieName(req.user.id), getTrustedDeviceClearCookieOptions());
  res.json({ success: true, message: 'Password changed. All sessions were revoked; sign in again with your new password.' });
};

export const listMyTrustedDevices = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const rate = await trustedDeviceMgmtLimiter.consume(`td:list:${req.user.id}`, 30, 10 * 60_000);
  if (rate.limited) {
    res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
    res.status(429).json({ success: false, message: 'Too many requests. Please try again later.' });
    return;
  }
  const now = new Date();
  const devices = await prisma.trustedDevice.findMany({
    where: { userId: req.user.id, revokedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, deviceLabel: true, createdAt: true, lastUsedAt: true, expiresAt: true },
  });
  res.json({ success: true, devices });
};

export const revokeMyTrustedDevice = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const rate = await trustedDeviceMgmtLimiter.consume(`td:revoke:${req.user.id}`, 30, 10 * 60_000);
  if (rate.limited) {
    res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
    res.status(429).json({ success: false, message: 'Too many requests. Please try again later.' });
    return;
  }
  const deviceId = String(req.params.deviceId || '');
  const now = new Date();
  const changed = await prisma.$transaction(async (tx) => {
    const result = await tx.trustedDevice.updateMany({
      where: { id: deviceId, userId: req.user!.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (result.count === 1) {
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'AUTH_TRUSTED_DEVICE_REVOKED',
          targetType: 'TRUSTED_DEVICE',
          targetId: deviceId,
        },
      });
    }
    return result;
  });
  if (changed.count !== 1) { res.status(404).json({ success: false, message: 'Trusted device not found.' }); return; }
  res.clearCookie(getTrustedDeviceCookieName(req.user.id), getTrustedDeviceClearCookieOptions());
  res.json({ success: true, message: 'Trusted device revoked.' });
};

export const revokeAllMyTrustedDevices = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  const rate = await trustedDeviceMgmtLimiter.consume(`td:revoke-all:${req.user.id}`, 15, 10 * 60_000);
  if (rate.limited) {
    res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
    res.status(429).json({ success: false, message: 'Too many requests. Please try again later.' });
    return;
  }
  const now = new Date();
  const [revoked] = await prisma.$transaction([
    prisma.trustedDevice.updateMany({ where: { userId: req.user.id, revokedAt: null }, data: { revokedAt: now } }),
    prisma.auditLog.create({
      data: {
        actorId: req.user.id,
        actorName: req.user.fullName,
        action: 'AUTH_TRUSTED_DEVICES_REVOKED_ALL',
        targetType: 'USER_ACCOUNT',
        targetId: req.user.id,
      },
    }),
  ]);
  res.clearCookie(getTrustedDeviceCookieName(req.user.id), getTrustedDeviceClearCookieOptions());
  res.json({ success: true, revokedCount: revoked.count, message: 'All trusted devices were revoked.' });
};
