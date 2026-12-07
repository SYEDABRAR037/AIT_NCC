import { Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  drillInstructorMayAccessTarget,
  getApprovedLeaveCadetIds,
  getAttendanceSessionAccessScope,
  getAuthorizedCadetIds,
  getEligibleCadetsForMuster,
  getSessionReportingRoster,
  mayAccessAttendanceSession,
} from './attendance.controller';
import {
  computeSessionAttendanceReport,
  DEFAULT_OPERATOR_LOCK_TTL_MS,
  formatScannerLeaseConflict,
  isPresentAttendanceStatus,
  mayReleaseScannerLease,
} from '../services/attendanceSessionControl.service';
import { nccCalendarDayBounds } from '../services/nccCalendarDate.service';
import { clearLocalGallery, isLocalBiometricVolunteerEnabled, replaceLocalGallery } from '../services/localFaceService.client';
import { decryptProtectedTemplateDescriptor, loadBiometricKeyring } from '../services/biometricCrypto.service';
import { localGalleryBlockMessage, localGalleryBlockReason } from '../services/localBiometricGallery.service';

type LocalGalleryResult = { templateCount: number; reason: string; blockedCadets: Array<{ fullName: string; regimentalNumber: string; reason: string }> };

async function refreshLocalBiometricGallery(sessionId: string, role: string, operatorId: string): Promise<LocalGalleryResult> {
  if (!isLocalBiometricVolunteerEnabled()) return { templateCount: 0, reason: 'LOCAL_BIOMETRICS_OFF', blockedCadets: [] };
  const scope = await getAttendanceSessionAccessScope(role, operatorId);
  const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, status: 'ACTIVE', ...scope.where }, select: { id: true, date: true, targetPlatoon: true } });
  if (!session) throw new Error('SESSION_NOT_ACTIVE_OR_VISIBLE');
  const roster = await getEligibleCadetsForMuster(role, operatorId, session.targetPlatoon || 'Unit Contingent', session.date);
  const cadetIds = roster.map((cadet) => cadet.id);
  const [enrollments, templateRows] = cadetIds.length ? await Promise.all([
    prisma.biometricEnrollment.findMany({
      where: { cadetId: { in: cadetIds } },
      select: { cadetId: true, status: true, revokedAt: true, consent: { select: { purpose: true, revokedAt: true } } },
    }),
    prisma.biometricTemplate.findMany({ where: { cadetId: { in: cadetIds } }, select: { cadetId: true, descriptor: true } }),
  ]) : [[], []];
  const enrollmentByCadet = new Map(enrollments.map((row: any) => [row.cadetId, row]));
  const templateByCadet = new Map(templateRows.map((row: any) => [row.cadetId, row]));
  const keyring = loadBiometricKeyring();
  const usableTemplates: Array<{ cadetId: string; descriptor: string }> = [];
  const blockedCadets: LocalGalleryResult['blockedCadets'] = [];
  for (const cadet of roster) {
    const enrollment: any = enrollmentByCadet.get(cadet.id);
    const template: any = templateByCadet.get(cadet.id);
    const checked = template ? decryptProtectedTemplateDescriptor(template.descriptor, cadet.id, keyring) : null;
    const reason = localGalleryBlockReason({
      enrollmentStatus: enrollment?.status,
      enrollmentRevoked: Boolean(enrollment?.revokedAt),
      consentPurpose: enrollment?.consent?.purpose,
      consentRevoked: Boolean(enrollment?.consent?.revokedAt),
      templateExists: Boolean(template),
      templateCheck: !checked ? undefined : checked.ok ? 'OK' : checked.code === 'EXISTING_TEMPLATE_KEY_UNAVAILABLE' ? 'KEY_UNAVAILABLE' : checked.code === 'EXISTING_TEMPLATE_INTEGRITY_FAILED' ? 'INTEGRITY_FAILED' : 'FORMAT_UNSUPPORTED',
    });
    if (reason) {
      blockedCadets.push({ fullName: cadet.fullName, regimentalNumber: cadet.regimentalNumber, reason: localGalleryBlockMessage(reason) });
      continue;
    }
    usableTemplates.push(template);
  }
  await replaceLocalGallery(sessionId, usableTemplates);
  return {
    templateCount: usableTemplates.length,
    reason: usableTemplates.length ? 'READY' : roster.length ? 'NO_ACTIVE_TEMPLATES_IN_AUTHORIZED_ROSTER' : 'NO_CADETS_IN_AUTHORIZED_SESSION_SCOPE',
    blockedCadets: blockedCadets.slice(0, 25),
  };
}

const SCANNER_OPERATOR_ROLES = ['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'];
const CORRECTION_ROLES = ['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'];
const REPORT_ACCESS_ROLES = ['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'];

const VALID_CORRECTION_STATUSES = ['PRESENT', 'MANUAL_PRESENT', 'ABSENT', 'EXCUSED', 'PENDING_REVIEW'] as const;

async function findAuthorizedSession(req: AuthRequest, sessionId: string) {
  const sessionScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id);
  const session = await prisma.trainingSession.findFirst({
    where: { id: String(sessionId), ...sessionScope.where },
  });
  if (!session) return { session: null, sessionScope, allowed: false, deniedStatus: 404 as const };
  const diAllowed = await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, session.targetPlatoon);
  if (!diAllowed) return { session: null, sessionScope, allowed: false, deniedStatus: 403 as const };
  return { session, sessionScope, allowed: true, deniedStatus: 200 as const };
}

export const startAttendanceScanner = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!SCANNER_OPERATOR_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance for scanner access.' });
      return;
    }

    const sessionId = String(req.params.sessionId || '');
    const forceTakeover = req.body?.forceTakeover === true && req.user.role === 'ADMIN_ANO';
    let leaseToken: string = crypto.randomUUID();
    const now = new Date();
    const lockExpiresAt = new Date(now.getTime() + DEFAULT_OPERATOR_LOCK_TTL_MS);

    const outcome = await prisma.$transaction(async (tx) => {
      const scope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const visible = await tx.trainingSession.findFirst({
        where: { id: sessionId, ...scope.where },
        select: { id: true, status: true, targetPlatoon: true, title: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true },
      });
      if (!visible) return { status: 404 as const, message: 'Attendance session not found.' };
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, visible.targetPlatoon, tx))) {
        return { status: 403 as const, message: 'Attendance session is outside your assigned platoon scope.' };
      }
      if (visible.status === 'PAUSED') {
        return { status: 409 as const, code: 'SESSION_PAUSED', message: 'This session is paused. Use the explicit Resume action before opening the scanner.' };
      }
      if (visible.status === 'CLOSED' || visible.status === 'CLOSING') {
        return { status: 400 as const, code: 'SESSION_CLOSED', message: 'Cannot start scanner on a closed or closing session.' };
      }
      if (visible.activeOperatorId === req.user!.id && visible.operatorLockExpiresAt && visible.operatorLockExpiresAt > now && visible.operatorLeaseToken) {
        // Reopening with the same authenticated operator extends, rather than
        // replaces, their still-valid token; sibling tabs stay usable.
        leaseToken = visible.operatorLeaseToken;
      }

      // Atomic conditional claim prevents TOCTOU race across multiple instances
      const lockCondition = forceTakeover
        ? {}
        : {
            OR: [
              { activeOperatorId: null },
              { activeOperatorId: req.user!.id },
              // A holder without an expiry is an abandoned legacy lease.
              { operatorLockExpiresAt: null },
              { operatorLockExpiresAt: { lte: now } },
            ],
          };

      const claimed = await tx.trainingSession.updateMany({
        where: {
          id: sessionId,
          status: 'ACTIVE',
          ...lockCondition,
        },
        data: {
          status: 'ACTIVE',
          activeOperatorId: req.user!.id,
          operatorLeaseToken: leaseToken,
          operatorLockedAt: now,
          operatorLockExpiresAt: lockExpiresAt,
        },
      });

      if (claimed.count !== 1) {
        const latest = await tx.trainingSession.findUnique({
          where: { id: sessionId },
          select: { activeOperatorId: true, operatorLockExpiresAt: true, status: true },
        });
        if (latest?.status === 'CLOSED' || latest?.status === 'CLOSING') {
          return { status: 400 as const, code: 'SESSION_CLOSED', message: 'Cannot start scanner on a CLOSED session.' };
        }
        const holder = latest?.activeOperatorId
          ? await tx.user.findUnique({ where: { id: latest.activeOperatorId }, select: { id: true, fullName: true, role: true } })
          : null;
        return {
          status: 409 as const,
          code: 'OPERATOR_LOCK_CONFLICT',
          message: formatScannerLeaseConflict(holder, latest?.operatorLockExpiresAt),
          activeOperator: holder || { id: latest?.activeOperatorId },
          lockExpiresAt: latest?.operatorLockExpiresAt,
        };
      }

      const updated = await tx.trainingSession.findUnique({ where: { id: sessionId } });
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_SCANNER_STARTED',
          targetType: 'TrainingSession',
          targetId: sessionId,
          details: `Operator ${req.user!.fullName} (${req.user!.role}) acquired scanner lock for "${visible.title}".`,
        },
      });

      return { status: 200 as const, session: updated };
    }, { isolationLevel: 'Serializable' });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({
        success: false,
        code: (outcome as any).code,
        message: outcome.message,
        ...((outcome as any).activeOperator ? { activeOperator: (outcome as any).activeOperator } : {}),
        ...((outcome as any).lockExpiresAt ? { lockExpiresAt: (outcome as any).lockExpiresAt } : {}),
      });
      return;
    }

    let gallery: LocalGalleryResult = { templateCount: 0, reason: isLocalBiometricVolunteerEnabled() ? 'GALLERY_NOT_LOADED' : 'LOCAL_BIOMETRICS_OFF', blockedCadets: [] };
    if (isLocalBiometricVolunteerEnabled()) {
      try { gallery = await refreshLocalBiometricGallery(sessionId, req.user.role, req.user.id); }
      catch (error: any) {
        gallery = { templateCount: 0, reason: String(error?.message || '').includes('BIOMETRIC_CRYPTO_CONFIG_INVALID') ? 'LOCAL_KEYRING_UNAVAILABLE' : 'GALLERY_LOAD_FAILED', blockedCadets: [] };
        console.warn('Local volunteer gallery unavailable; manual attendance remains active.');
      }
    }

    res.json({
      success: true,
      message: 'Attendance scanner active.',
      session: outcome.session,
      operatorLock: {
        operatorId: req.user.id,
        operatorName: req.user.fullName,
        leaseToken,
        expiresAt: lockExpiresAt,
      },
      localVolunteerBiometric: { available: gallery.templateCount > 0, templateCount: gallery.templateCount, reason: gallery.reason, blockedCadets: gallery.blockedCadets },
    });
  } catch (error: any) {
    if (error?.code === 'P2034') {
      const sessionId = String(req.params.sessionId || '');
      const scope = req.user ? await getAttendanceSessionAccessScope(req.user.role, req.user.id).catch(() => null) : null;
      const current = scope ? await prisma.trainingSession.findFirst({ where: { id: sessionId, ...scope.where } , select: { id: true, title: true, status: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true, targetPlatoon: true } }).catch(() => null) : null;
      if (!current || !req.user || !(await drillInstructorMayAccessTarget(req.user.role, req.user.id, current.targetPlatoon).catch(() => false))) {
        res.status(409).json({ success: false, code: 'OPERATOR_LOCK_CONFLICT', message: 'Scanner state changed during acquisition. Refresh session access and retry.' });
        return;
      }
      // A second open from the same operator can race the first serializable
      // claim. Reuse/renew that operator's valid lease instead of displaying a
      // false conflict; null and expired leases are reclaimable as well.
      const now = new Date();
      const canRecover = current.status === 'ACTIVE' && (
        current.activeOperatorId === req.user.id
        || !current.operatorLockExpiresAt
        || current.operatorLockExpiresAt <= now
      );
      if (canRecover) {
        const sameActiveLease = current.activeOperatorId === req.user.id && Boolean(current.operatorLockExpiresAt && current.operatorLockExpiresAt > now && current.operatorLeaseToken);
        const leaseToken = sameActiveLease ? current.operatorLeaseToken! : crypto.randomUUID();
        const expiresAt = new Date(now.getTime() + DEFAULT_OPERATOR_LOCK_TTL_MS);
        const updated = await prisma.trainingSession.updateMany({
          where: {
            id: sessionId,
            status: 'ACTIVE',
            ...scope!.where,
            ...(sameActiveLease
              ? { activeOperatorId: req.user.id, operatorLeaseToken: current.operatorLeaseToken, operatorLockExpiresAt: { gt: now } }
              : { OR: [
                { activeOperatorId: req.user.id },
                { activeOperatorId: null },
                { operatorLockExpiresAt: null },
                { operatorLockExpiresAt: { lte: now } },
              ] }),
          },
          data: sameActiveLease
            ? { operatorLockExpiresAt: expiresAt }
            : { activeOperatorId: req.user.id, operatorLeaseToken: leaseToken, operatorLockedAt: now, operatorLockExpiresAt: expiresAt },
        }).catch(() => ({ count: 0 }));
        if (updated.count === 1) {
          const session = await prisma.trainingSession.findUnique({ where: { id: sessionId } });
          let gallery: LocalGalleryResult = { templateCount: 0, reason: 'LOCAL_BIOMETRICS_OFF', blockedCadets: [] };
          if (isLocalBiometricVolunteerEnabled()) {
            try { gallery = await refreshLocalBiometricGallery(sessionId, req.user.role, req.user.id); }
            catch (error: any) { gallery = { templateCount: 0, reason: String(error?.message || '').includes('BIOMETRIC_CRYPTO_CONFIG_INVALID') ? 'LOCAL_KEYRING_UNAVAILABLE' : 'GALLERY_LOAD_FAILED', blockedCadets: [] }; }
          }
          res.status(200).json({ success: true, message: 'Attendance scanner active.', session, operatorLock: { operatorId: req.user.id, operatorName: req.user.fullName, leaseToken, expiresAt }, localVolunteerBiometric: { available: gallery.templateCount > 0, templateCount: gallery.templateCount, reason: gallery.reason, blockedCadets: gallery.blockedCadets } });
          return;
        }
      }
      const holder = current?.activeOperatorId
        ? await prisma.user.findUnique({ where: { id: current.activeOperatorId }, select: { id: true, fullName: true, role: true } }).catch(() => null)
        : null;
      const expires = current?.operatorLockExpiresAt;
      res.status(409).json({ success: false, code: 'OPERATOR_LOCK_CONFLICT', message: holder
        ? formatScannerLeaseConflict(holder, expires)
        : 'Scanner ownership changed during acquisition; retry to read the current lease.',
      ...(holder ? { activeOperator: holder } : {}), ...(expires ? { lockExpiresAt: expires } : {}) });
      return;
    }
    console.error('startAttendanceScanner error:', error);
    res.status(500).json({ success: false, message: 'Failed to start attendance scanner.' });
  }
};

/** Release only the current lease, and only by its owner or an ANO administrator. */
export const releaseAttendanceScannerLease = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) {
      res.status(403).json({ success: false, code: 'LEASE_RELEASE_FORBIDDEN', message: 'Only the lease owner or ANO/Admin may release scanner control.' }); return;
    }
    const sessionId = String(req.params.sessionId || '');
    const result = await prisma.$transaction(async (tx) => {
      const scope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const session = await tx.trainingSession.findFirst({ where: { id: sessionId, ...scope.where }, select: { id: true, title: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true } });
      if (!session) return { status: 404 as const, message: 'Attendance session not found in your current scope.' };
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, session.targetPlatoon, tx))) return { status: 403 as const, message: 'Attendance session is outside your current assignment scope.' };
      if (!session.activeOperatorId) return { status: 200 as const, released: false, message: 'No scanner lease is currently held.' };
      if (!mayReleaseScannerLease(req.user!.role, req.user!.id, session.activeOperatorId)) return { status: 403 as const, message: 'Only the lease owner or ANO/Admin may release this scanner lease.' };
      const changed = await tx.trainingSession.updateMany({
        where: { id: sessionId, activeOperatorId: session.activeOperatorId, operatorLeaseToken: session.operatorLeaseToken },
        data: { activeOperatorId: null, operatorLeaseToken: null, operatorLockedAt: null, operatorLockExpiresAt: null },
      });
      if (changed.count !== 1) return { status: 409 as const, message: 'Scanner lease changed before release; refresh session state and retry.' };
      await tx.auditLog.create({ data: { actorId: req.user!.id, actorName: req.user!.fullName, action: 'ATTENDANCE_SCANNER_LEASE_RELEASED', targetType: 'TrainingSession', targetId: sessionId, details: `Scanner lease for "${session.title}" released by ${req.user!.fullName} (${req.user!.role}).` } });
      return { status: 200 as const, released: true, message: 'Scanner lease released. The session remains open.' };
    }, { isolationLevel: 'Serializable' });
    res.status(result.status).json({ success: result.status === 200, ...result });
  } catch (error: any) {
    if (error?.code === 'P2034') { res.status(409).json({ success: false, code: 'LEASE_CHANGED', message: 'Scanner lease changed concurrently; refresh and retry.' }); return; }
    console.error('releaseAttendanceScannerLease error:', error);
    res.status(500).json({ success: false, message: 'Unable to release scanner lease.' });
  }
};

/** Reload the session gallery when a scanner opens with an empty gallery. */
export const refreshAttendanceScannerGallery = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || !['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) {
      res.status(403).json({ success: false, code: 'GALLERY_REFRESH_FORBIDDEN', message: 'Only an authorized attendance operator can reload this session gallery.' }); return;
    }
    if (!isLocalBiometricVolunteerEnabled()) {
      res.json({ success: true, localVolunteerBiometric: { available: false, templateCount: 0, reason: 'LOCAL_BIOMETRICS_OFF', blockedCadets: [] } }); return;
    }
    const sessionId = String(req.params.sessionId || '');
    const leaseToken = typeof req.body?.leaseToken === 'string' ? req.body.leaseToken : '';
    const scope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, status: 'ACTIVE', ...scope.where }, select: { id: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true } });
    if (!session || !(await drillInstructorMayAccessTarget(req.user.role, req.user.id, session.targetPlatoon))) {
      res.status(404).json({ success: false, code: 'SESSION_NOT_VISIBLE', message: 'Attendance session is not in your current scope.' }); return;
    }
    if (session.activeOperatorId !== req.user.id || !leaseToken || session.operatorLeaseToken !== leaseToken || !session.operatorLockExpiresAt || session.operatorLockExpiresAt <= new Date()) {
      res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Reclaim scanner control before reloading the gallery.' }); return;
    }
    const gallery = await refreshLocalBiometricGallery(sessionId, req.user.role, req.user.id);
    res.json({ success: true, localVolunteerBiometric: { available: gallery.templateCount > 0, templateCount: gallery.templateCount, reason: gallery.reason, blockedCadets: gallery.blockedCadets } });
  } catch (error: any) {
    const reason = String(error?.message || '').includes('BIOMETRIC_CRYPTO_CONFIG_INVALID') ? 'LOCAL_KEYRING_UNAVAILABLE' : 'GALLERY_LOAD_FAILED';
    res.status(503).json({ success: false, code: reason, message: reason === 'LOCAL_KEYRING_UNAVAILABLE' ? 'The local biometric encryption key is unavailable. Restore the matching local keyring, then reopen the scanner.' : 'The session gallery could not be reloaded. Check the local face service and retry.' });
  }
};

export const heartbeatAttendanceScanner = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!SCANNER_OPERATOR_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance.' });
      return;
    }

    const sessionId = String(req.params.sessionId || '');
    const leaseToken = typeof req.body?.leaseToken === 'string' ? req.body.leaseToken.trim() : '';
    const now = new Date();
    const nextExpiresAt = new Date(now.getTime() + DEFAULT_OPERATOR_LOCK_TTL_MS);

    const renewed = await prisma.trainingSession.updateMany({
      where: {
        id: sessionId,
        status: 'ACTIVE',
        activeOperatorId: req.user.id,
        operatorLockExpiresAt: { gt: now },
        ...(leaseToken ? { operatorLeaseToken: leaseToken } : {}),
      },
      data: { operatorLockExpiresAt: nextExpiresAt },
    });

    if (renewed.count !== 1) {
      res.status(409).json({
        success: false,
        code: 'STALE_OPERATOR_LEASE',
        message: 'Operator scanner lock expired or was superseded. Re-acquire scanner control.',
      });
      return;
    }

    res.json({ success: true, expiresAt: nextExpiresAt });
  } catch (error) {
    console.error('heartbeatAttendanceScanner error:', error);
    res.status(500).json({ success: false, message: 'Failed to refresh scanner lock.' });
  }
};

export const pauseAttendanceScanner = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!SCANNER_OPERATOR_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance.' });
      return;
    }
    const sessionId = String(req.params.sessionId || '');
    const now = new Date();

    const outcome = await prisma.$transaction(async (tx) => {
      const scope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const visible = await tx.trainingSession.findFirst({
        where: { id: sessionId, ...scope.where },
        select: { id: true, title: true, status: true, targetPlatoon: true },
      });
      if (!visible) return { status: 404 as const, message: 'Attendance session not found.' };
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, visible.targetPlatoon, tx))) {
        return { status: 403 as const, message: 'Attendance session is outside your assigned platoon scope.' };
      }
      if (visible.status === 'CLOSED' || visible.status === 'CLOSING') {
        return { status: 400 as const, code: 'SESSION_CLOSED', message: 'Session is already CLOSED.' };
      }

      // A currently assigned Senior or Platoon Senior can pause the shared
      // fall-in. Drill Instructors retain the existing scanner-lease restriction.
      const lockGuard = ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user!.role)
        ? {}
        : {
            OR: [
              { activeOperatorId: null },
              { activeOperatorId: req.user!.id },
              { operatorLockExpiresAt: null },
              { operatorLockExpiresAt: { lte: now } },
            ],
          };

      const changed = await tx.trainingSession.updateMany({
        where: { id: sessionId, status: 'ACTIVE', ...lockGuard },
        data: {
          status: 'PAUSED',
          pausedAt: now,
          activeOperatorId: null,
          operatorLeaseToken: null,
          operatorLockedAt: null,
          operatorLockExpiresAt: null,
        },
      });
      if (changed.count !== 1) {
        return { status: 409 as const, code: 'OPERATOR_LOCK_CONFLICT', message: 'The scanner is controlled by another operator. The session was not paused.' };
      }

      const updated = await tx.trainingSession.findUnique({ where: { id: sessionId } });
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_SCANNER_PAUSED',
          targetType: 'TrainingSession',
          targetId: sessionId,
          details: `Session "${visible.title}" paused by ${req.user!.fullName}.`,
        },
      });
      return { status: 200 as const, session: updated };
    }, { isolationLevel: 'Serializable' });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ success: false, code: (outcome as any).code, message: outcome.message });
      return;
    }

    res.json({ success: true, message: 'Attendance scanner paused.', session: outcome.session });
  } catch (error: any) {
    if (error?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'SESSION_STATE_CHANGED', message: 'Session state changed concurrently.' });
      return;
    }
    console.error('pauseAttendanceScanner error:', error);
    res.status(500).json({ success: false, message: 'Failed to pause attendance scanner.' });
  }
};

export const resumeAttendanceScanner = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!SCANNER_OPERATOR_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance.' });
      return;
    }
    const sessionId = String(req.params.sessionId || '');
    const now = new Date();
    const lockExpiresAt = new Date(now.getTime() + DEFAULT_OPERATOR_LOCK_TTL_MS);
    const leaseToken = crypto.randomUUID();

    const outcome = await prisma.$transaction(async (tx) => {
      const scope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const visible = await tx.trainingSession.findFirst({
        where: { id: sessionId, ...scope.where },
        select: { id: true, title: true, status: true, targetPlatoon: true },
      });
      if (!visible) return { status: 404 as const, message: 'Attendance session not found.' };
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, visible.targetPlatoon, tx))) {
        return { status: 403 as const, message: 'Attendance session is outside your assigned platoon scope.' };
      }
      if (visible.status === 'CLOSED' || visible.status === 'CLOSING') {
        return { status: 400 as const, code: 'SESSION_CLOSED', message: 'Closed sessions cannot be resumed.' };
      }

      const claimed = await tx.trainingSession.updateMany({
        where: {
          id: sessionId,
          status: 'PAUSED',
          OR: [
            { activeOperatorId: null },
            { activeOperatorId: req.user!.id },
            { operatorLockExpiresAt: null },
            { operatorLockExpiresAt: { lte: now } },
          ],
        },
        data: {
          status: 'ACTIVE',
          pausedAt: null,
          activeOperatorId: req.user!.id,
          operatorLeaseToken: leaseToken,
          operatorLockedAt: now,
          operatorLockExpiresAt: lockExpiresAt,
        },
      });
      if (claimed.count !== 1) {
        return { status: 409 as const, code: 'OPERATOR_LOCK_CONFLICT', message: 'Session is not paused or another operator holds the scanner lock.' };
      }

      const updated = await tx.trainingSession.findUnique({ where: { id: sessionId } });
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_SCANNER_RESUMED',
          targetType: 'TrainingSession',
          targetId: sessionId,
          details: `Session "${visible.title}" resumed by ${req.user!.fullName}.`,
        },
      });
      return { status: 200 as const, session: updated };
    }, { isolationLevel: 'Serializable' });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ success: false, code: (outcome as any).code, message: outcome.message });
      return;
    }

    let gallery: LocalGalleryResult = { templateCount: 0, reason: 'LOCAL_BIOMETRICS_OFF', blockedCadets: [] };
    if (isLocalBiometricVolunteerEnabled()) {
      try { gallery = await refreshLocalBiometricGallery(sessionId, req.user.role, req.user.id); }
      catch (error: any) { gallery = { templateCount: 0, reason: String(error?.message || '').includes('BIOMETRIC_CRYPTO_CONFIG_INVALID') ? 'LOCAL_KEYRING_UNAVAILABLE' : 'GALLERY_LOAD_FAILED', blockedCadets: [] }; }
    }

    res.json({
      success: true,
      message: 'Attendance scanner resumed.',
      session: outcome.session,
      operatorLock: { operatorId: req.user.id, operatorName: req.user.fullName, leaseToken, expiresAt: lockExpiresAt },
      localVolunteerBiometric: { available: gallery.templateCount > 0, templateCount: gallery.templateCount, reason: gallery.reason, blockedCadets: gallery.blockedCadets },
    });
  } catch (error: any) {
    if (error?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'SESSION_STATE_CHANGED', message: 'Session state changed concurrently.' });
      return;
    }
    console.error('resumeAttendanceScanner error:', error);
    res.status(500).json({ success: false, message: 'Failed to resume attendance scanner.' });
  }
};

export const getAttendanceDashboardOverview = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!REPORT_ACCESS_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized dashboard access.' });
      return;
    }
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);

    const cadetWhere: any = { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } };
    if (authorizedIds !== null) cadetWhere.id = { in: authorizedIds };

    const [totalRegisteredCadets, totalEnrolledCadets, sessions] = await Promise.all([
      prisma.user.count({ where: cadetWhere }),
      prisma.biometricEnrollment.count({
        where: {
          status: 'ENROLLED',
          ...(authorizedIds !== null ? { cadetId: { in: authorizedIds } } : {}),
        },
      }),
      prisma.trainingSession.findMany({
        where: sessionScope.where,
        select: {
          id: true,
          status: true,
          attendance: { select: { status: true, cadetId: true } },
        },
      }),
    ]);

    let totalPresent = 0;
    let totalAbsent = 0;
    let pendingSessions = 0;

    for (const s of sessions) {
      if (s.status !== 'CLOSED') pendingSessions += 1;
      const scopedRecords = authorizedIds === null
        ? s.attendance
        : s.attendance.filter((a) => authorizedIds.includes(a.cadetId));
      totalPresent += scopedRecords.filter((a) => isPresentAttendanceStatus(a.status)).length;
      totalAbsent += scopedRecords.filter((a) => a.status === 'ABSENT').length;
    }

    res.json({
      success: true,
      stats: {
        totalRegisteredCadets,
        totalEnrolledCadets,
        totalSessions: sessions.length,
        totalPresent,
        totalAbsent,
        pendingSessions,
      },
    });
  } catch (error) {
    console.error('getAttendanceDashboardOverview error:', error);
    res.status(500).json({ success: false, message: 'Failed to load attendance dashboard statistics.' });
  }
};

export const getAttendanceHistory = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!REPORT_ACCESS_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized attendance history access.' });
      return;
    }
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const platoonFilter = req.query.platoon ? String(req.query.platoon).trim() : '';
    const statusFilter = req.query.status ? String(req.query.status).trim().toUpperCase() : '';

    const where: any = { ...sessionScope.where };
    if (platoonFilter && platoonFilter !== 'ALL') where.targetPlatoon = platoonFilter;
    if (statusFilter && ['ACTIVE', 'PAUSED', 'CLOSED'].includes(statusFilter)) where.status = statusFilter;

    const sessions = await prisma.trainingSession.findMany({
      where,
      include: {
        attendance: {
          where: sessionScope.authorizedCadetIds === null ? {} : { cadetId: { in: sessionScope.authorizedCadetIds } },
          select: {
            cadetId: true, status: true, verificationMethod: true, verificationStatus: true,
            createdAt: true, updatedAt: true, correctionReason: true,
            cadet: { select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, wingCategory: true, cadetCategory: true } },
          },
        },
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });

    const authorizedCadetFilter = sessionScope.authorizedCadetIds === null ? {} : { id: { in: sessionScope.authorizedCadetIds } };
    const activeCadets = await prisma.user.findMany({
      where: { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] }, ...authorizedCadetFilter },
      select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, wingCategory: true, cadetCategory: true },
    });
    const dateBounds = sessions.map((session) => nccCalendarDayBounds(session.date));
    const earliestDate = dateBounds.length ? new Date(Math.min(...dateBounds.map((bounds) => bounds.start.getTime()))) : null;
    const latestDate = dateBounds.length ? new Date(Math.max(...dateBounds.map((bounds) => bounds.end.getTime()))) : null;
    const leaveRows = activeCadets.length && earliestDate && latestDate
      ? await prisma.leave.findMany({
        where: {
          cadetId: { in: activeCadets.map((cadet) => cadet.id) }, status: 'APPROVED',
          startDate: { lte: latestDate }, endDate: { gte: earliestDate },
        },
        select: { cadetId: true, startDate: true, endDate: true },
      })
      : [];

    const history = sessions.map((s) => {
        const sessionTarget = s.targetPlatoon || 'Unit Contingent';
        const scopedAttendance = s.attendance.filter((record: any) =>
          !sessionTarget || ['All Cadets', 'Unit Contingent'].includes(sessionTarget) || record.cadet.platoonName === sessionTarget,
        );
        const roster = s.status === 'CLOSED'
          ? scopedAttendance.map((record: any) => record.cadet)
          : activeCadets.filter((cadet) => !sessionTarget || ['All Cadets', 'Unit Contingent'].includes(sessionTarget) || cadet.platoonName === sessionTarget);
        const rosterIds = new Set(roster.map((cadet) => cadet.id));
        const rows = scopedAttendance.filter((record: any) => rosterIds.has(record.cadetId));
        const bounds = nccCalendarDayBounds(s.date);
        const leaveIds = s.status === 'CLOSED'
          ? new Set<string>()
          : new Set(leaveRows.filter((leave) => leave.startDate <= bounds.end && leave.endDate >= bounds.start && rosterIds.has(leave.cadetId)).map((leave) => leave.cadetId));
        const report = computeSessionAttendanceReport({
          reportingRoster: roster,
          attendanceRecords: rows,
          approvedLeaveCadetIds: leaveIds,
          isClosed: s.status === 'CLOSED',
        });
        return {
          id: s.id,
          title: s.title,
          activity: s.activity,
          targetPlatoon: s.targetPlatoon,
          location: s.location,
          timing: s.timing,
          startTime: s.startTime,
          endTime: s.endTime,
          notes: s.notes,
          date: s.date,
          status: s.status,
          expectedCount: report.totals.expected,
          totalRosterCount: report.totals.totalRoster,
          presentCount: report.totals.present,
          absentCount: report.totals.absent,
          excusedCount: report.totals.excused,
          pendingCount: report.totals.pending,
          pendingReviewCount: report.totals.pendingReviewCount,
          attendancePercentage: report.totals.attendancePercentage,
        };
      });
    res.json({ success: true, count: history.length, history });
  } catch (error) {
    console.error('getAttendanceHistory error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve attendance history.' });
  }
};

export const getSessionFullReport = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!REPORT_ACCESS_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized report access.' });
      return;
    }
    const { session, sessionScope, allowed, deniedStatus } = await findAuthorizedSession(req, String(req.params.sessionId || ''));
    if (!allowed || !session) {
      res.status(deniedStatus).json({ success: false, message: 'Attendance session not found.' });
      return;
    }

    const targetPlatoon = session.targetPlatoon || 'Unit Contingent';
    const closed = session.status === 'CLOSED';
    const authorizedIds = sessionScope.authorizedCadetIds;
    const scopedAttendanceWhere = {
      sessionId: session.id,
      ...(authorizedIds === null ? {} : { cadetId: { in: authorizedIds } }),
      ...(targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)
        ? { cadet: { is: { platoonName: targetPlatoon } } }
        : {}),
    };

    const [attendanceRecords, correctionLogs] = await Promise.all([
      prisma.trainingAttendance.findMany({
        where: scopedAttendanceWhere,
        include: {
          cadet: {
            select: {
              id: true,
              fullName: true,
              regimentalNumber: true,
              collegeRollNumber: true,
              platoonName: true,
              wingCategory: true,
              cadetCategory: true,
            },
          },
        },
        orderBy: { cadet: { fullName: 'asc' } },
      }),
      prisma.attendanceCorrectionLog.findMany({
        where: {
          sessionId: session.id,
          ...(authorizedIds === null ? {} : { cadetId: { in: authorizedIds } }),
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const reportingRoster = closed
      ? attendanceRecords.map((r: any) => r.cadet)
      : await getSessionReportingRoster(req.user.role, req.user.id, targetPlatoon, session.date);

    const rosterIds = reportingRoster.map((c: any) => c.id);
    const approvedLeaveIds = closed
      ? new Set<string>()
      : await getApprovedLeaveCadetIds(prisma, rosterIds, session.date);

    const report = computeSessionAttendanceReport({
      reportingRoster,
      attendanceRecords,
      approvedLeaveCadetIds: approvedLeaveIds,
      isClosed: closed,
    });

    res.json({
      success: true,
      session: {
        id: session.id,
        title: session.title,
        activity: session.activity,
        targetPlatoon: session.targetPlatoon,
        location: session.location,
        timing: session.timing,
        startTime: session.startTime,
        endTime: session.endTime,
        notes: session.notes,
        date: session.date,
        status: session.status,
      },
      ...report,
      correctionLogs,
      // Unified canonical `report` envelope for existing contracts
      report: {
        session: { id: session.id, title: session.title, activity: session.activity, date: session.date, status: session.status },
        counts: {
          totalRoster: report.totals.totalRoster,
          eligible: report.totals.eligible,
          expected: report.totals.expected,
          present: report.totals.present,
          manualPresent: report.totals.manualPresent,
          absent: report.totals.absent,
          excused: report.totals.excused,
          pending: report.totals.pending,
          percentage: report.totals.percentage,
        },
        platoons: report.platoonBreakdown,
        hisSws: report.hisSws,
        herSws: report.herSws,
        unassigned: report.unassigned,
        swSd: report.swSd,
        records: report.cadetRows.map((r) => ({
          cadetId: r.cadetId,
          fullName: r.fullName,
          regimentalNumber: r.regimentalNumber,
          platoonName: r.platoonName,
          category: r.category,
          categoryLabel: r.categoryLabel,
          status: r.status,
          markedAt: r.markedAt,
          method: r.verificationMethod,
        })),
        categoryBreakdownAvailable: report.swSd.complete,
      },
    });
  } catch (error) {
    console.error('getSessionFullReport error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate attendance report.' });
  }
};

export const getSessionAttendanceRecords = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!REPORT_ACCESS_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized record access.' });
      return;
    }
    const { session, sessionScope, allowed, deniedStatus } = await findAuthorizedSession(req, String(req.params.sessionId || ''));
    if (!allowed || !session) {
      res.status(deniedStatus).json({ success: false, message: 'Attendance session not found.' });
      return;
    }

    const authorizedIds = sessionScope.authorizedCadetIds;
    const [records, corrections] = await Promise.all([
      prisma.trainingAttendance.findMany({
        where: {
          sessionId: session.id,
          ...(authorizedIds === null ? {} : { cadetId: { in: authorizedIds } }),
        },
        include: {
          cadet: {
            select: {
              id: true,
              fullName: true,
              regimentalNumber: true,
              collegeRollNumber: true,
              platoonName: true,
              wingCategory: true,
              cadetCategory: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.attendanceCorrectionLog.findMany({
        where: {
          sessionId: session.id,
          ...(authorizedIds === null ? {} : { cadetId: { in: authorizedIds } }),
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    res.json({ success: true, sessionId: session.id, records, corrections });
  } catch (error) {
    console.error('getSessionAttendanceRecords error:', error);
    res.status(500).json({ success: false, message: 'Failed to load attendance records.' });
  }
};

export const correctAttendanceRecord = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!CORRECTION_ROLES.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient privileges for attendance correction.' });
      return;
    }

    const sessionId = String(req.params.sessionId || '');
    const cadetId = String(req.body?.cadetId || '').trim();
    const newStatus = String(req.body?.status || '').trim().toUpperCase();
    const reason = String(req.body?.reason || '').trim();

    if (!cadetId) {
      res.status(400).json({ success: false, message: 'cadetId is required.' });
      return;
    }
    if (!VALID_CORRECTION_STATUSES.includes(newStatus as any)) {
      res.status(400).json({
        success: false,
        message: `Status must be one of: ${VALID_CORRECTION_STATUSES.join(', ')}.`,
      });
      return;
    }
    if (reason.length < 8) {
      res.status(400).json({
        success: false,
        code: 'CORRECTION_REASON_REQUIRED',
        message: 'A clear reason (at least 8 characters) is mandatory for attendance corrections and overrides.',
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const scope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const session = await tx.trainingSession.findFirst({
        where: { id: sessionId, ...scope.where },
        select: { id: true, date: true, status: true, targetPlatoon: true },
      });
      if (!session) throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, session.targetPlatoon, tx))) {
        throw Object.assign(new Error('SESSION_OUT_OF_SCOPE'), { code: 'SESSION_OUT_OF_SCOPE' });
      }
      if (!(await mayAccessAttendanceSession(req.user!.role, req.user!.id, session, tx))) {
        throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
      }
      if (session.status === 'CLOSING') {
        throw Object.assign(new Error('SESSION_CLOSING'), { code: 'SESSION_CLOSING' });
      }
      if (session.status === 'CLOSED' && !['ADMIN_ANO', 'PLATOON_SENIOR'].includes(req.user!.role)) {
        throw Object.assign(new Error('CLOSED_SESSION_OVERRIDE_RESTRICTED'), { code: 'CLOSED_SESSION_OVERRIDE_RESTRICTED' });
      }

      const txAuthorizedIds = await getAuthorizedCadetIds(req.user!.role, req.user!.id, tx);
      if (txAuthorizedIds !== null && !txAuthorizedIds.includes(cadetId)) {
        throw Object.assign(new Error('CADET_OUT_OF_SCOPE'), { code: 'CADET_OUT_OF_SCOPE' });
      }

      const cadet = await tx.user.findFirst({
        where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
        select: { id: true, fullName: true, regimentalNumber: true, platoonName: true },
      });
      if (!cadet) throw Object.assign(new Error('CADET_NOT_FOUND'), { code: 'CADET_NOT_FOUND' });

      const { start: dayStart, end: dayEnd } = nccCalendarDayBounds(session.date);
      const activeLeave = await tx.leave.findFirst({
        where: { cadetId: cadet.id, status: 'APPROVED', startDate: { lte: dayEnd }, endDate: { gte: dayStart } },
        select: { id: true },
      });

      if ((newStatus === 'PRESENT' || newStatus === 'MANUAL_PRESENT') && activeLeave) {
        throw Object.assign(new Error('APPROVED_LEAVE'), { code: 'APPROVED_LEAVE' });
      }

      const newMethod = newStatus === 'MANUAL_PRESENT' || newStatus === 'PRESENT'
        ? 'MANUAL_OVERRIDE'
        : newStatus === 'EXCUSED'
          ? activeLeave ? 'APPROVED_LEAVE' : 'MANUAL_EXCUSED'
          : newStatus === 'PENDING_REVIEW'
            ? 'MANUAL_REVIEW'
            : 'MANUAL_ABSENT_OVERRIDE';

      const existing = await tx.trainingAttendance.findUnique({
        where: { sessionId_cadetId: { sessionId: session.id, cadetId: cadet.id } },
      });
      const previousStatus = existing?.status || 'UNMARKED';
      const previousMethod = existing?.verificationMethod || null;

      const updatedRecord = await tx.trainingAttendance.upsert({
        where: { sessionId_cadetId: { sessionId: session.id, cadetId: cadet.id } },
        create: {
          sessionId: session.id,
          cadetId: cadet.id,
          status: newStatus,
          verificationMethod: newMethod,
          verificationStatus: newStatus === 'PENDING_REVIEW' ? 'PENDING_REVIEW' : 'VERIFIED',
          verifiedBy: `${req.user!.fullName} (${req.user!.role})`,
          correctionReason: reason,
        },
        update: {
          status: newStatus,
          verificationMethod: newMethod,
          verificationStatus: newStatus === 'PENDING_REVIEW' ? 'PENDING_REVIEW' : 'VERIFIED',
          verifiedBy: `${req.user!.fullName} (${req.user!.role})`,
          correctionReason: reason,
        },
      });

      const correctionLog = await tx.attendanceCorrectionLog.create({
        data: {
          attendanceId: updatedRecord.id,
          sessionId: session.id,
          cadetId: cadet.id,
          previousStatus,
          newStatus,
          previousMethod,
          newMethod,
          reason,
          correctedById: req.user!.id,
          correctedByName: req.user!.fullName,
        },
      });

      const [presentCount, absentCount] = await Promise.all([
        tx.trainingAttendance.count({
          where: { sessionId: session.id, status: { in: ['PRESENT', 'MANUAL_PRESENT'] } },
        }),
        tx.trainingAttendance.count({
          where: { sessionId: session.id, status: 'ABSENT' },
        }),
      ]);

      await tx.trainingSession.update({
        where: { id: session.id },
        data: { presentCount, absentCount },
      });

      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_CORRECTION_RECORDED',
          targetType: 'TrainingAttendance',
          targetId: updatedRecord.id,
          details: JSON.stringify({
            cadetId: cadet.id,
            regimentalNumber: cadet.regimentalNumber,
            previousStatus,
            newStatus,
            newMethod,
            reason,
          }),
        },
      });

      return { cadet, updatedRecord, correctionLog, presentCount, absentCount };
    }, { isolationLevel: 'Serializable' });

    res.json({
      success: true,
      message: `Attendance updated to ${newStatus} for ${result.cadet.fullName}.`,
      record: result.updatedRecord,
      correction: result.correctionLog,
      counts: { present: result.presentCount, absent: result.absentCount },
    });
  } catch (error: any) {
    if (error?.code === 'SESSION_NOT_FOUND') { res.status(404).json({ success: false, message: 'Attendance session not found.' }); return; }
    if (error?.code === 'SESSION_OUT_OF_SCOPE' || error?.code === 'CADET_OUT_OF_SCOPE') { res.status(403).json({ success: false, message: 'Target is outside your authorized scope.' }); return; }
    if (error?.code === 'CLOSED_SESSION_OVERRIDE_RESTRICTED') { res.status(403).json({ success: false, code: error.code, message: 'Only ADMIN_ANO or PLATOON_SENIOR may correct closed sessions.' }); return; }
    if (error?.code === 'APPROVED_LEAVE') { res.status(400).json({ success: false, code: error.code, message: 'Cannot override to present while approved leave is active for this date.' }); return; }
    if (error?.code === 'CADET_NOT_FOUND') { res.status(404).json({ success: false, message: 'Eligible active/approved cadet not found.' }); return; }
    if (error?.code === 'SESSION_CLOSING' || error?.code === 'P2034') { res.status(409).json({ success: false, message: 'Session is updating concurrently. Retry.' }); return; }
    console.error('correctAttendanceRecord error:', error);
    res.status(500).json({ success: false, message: 'Failed to record attendance correction.' });
  }
};

export const recoverSessionNotifications = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Insufficient role privileges to recover attendance notifications.' });
      return;
    }

    const { session, allowed, deniedStatus } = await findAuthorizedSession(req, String(req.params.sessionId || ''));
    if (!allowed || !session) {
      res.status(deniedStatus).json({ success: false, message: 'Attendance session not found or outside authorized scope.' });
      return;
    }

    const { recoverAttendanceNotificationJobs } = await import('../services/attendanceNotification.service');
    const notificationId = req.body?.notificationId ? String(req.body.notificationId).trim() : undefined;
    const includeProviderUnavailable = req.body?.includeProviderUnavailable !== false;
    const result = await recoverAttendanceNotificationJobs({
      sessionId: session.id,
      notificationId,
      includeProviderUnavailable,
    });

    await prisma.auditLog.create({
      data: {
        actorId: req.user.id,
        actorName: req.user.fullName,
        action: 'ATTENDANCE_NOTIFICATION_RECOVERY_TRIGGERED',
        targetType: 'TrainingSession',
        targetId: session.id,
        details: JSON.stringify({
          recoveredCount: result.recoveredCount,
          notificationId: notificationId || null,
          includeProviderUnavailable,
        }),
      },
    });

    res.json({
      success: true,
      sessionId: session.id,
      recoveredCount: result.recoveredCount,
      message: `${result.recoveredCount} notification job(s) requeued for durable delivery.`,
    });
  } catch (error) {
    console.error('recoverSessionNotifications error:', error);
    res.status(500).json({ success: false, message: 'Failed to recover session notifications.' });
  }
};
