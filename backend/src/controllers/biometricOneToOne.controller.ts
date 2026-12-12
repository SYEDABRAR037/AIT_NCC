import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { isLocalBiometricVolunteerEnabled } from '../services/localFaceService.client';
import { verifySelectedCadetFace } from '../services/biometricSelectedCadetVerification.service';
import { getAttendanceSessionAccessScope, getEligibleCadetsForMuster, recordVerifiedBiometricAttendance } from './attendance.controller';

type UploadedFrame = { buffer: Buffer; mimetype: string; size: number };
const scannerRoles = new Set(['SENIOR', 'PLATOON_SENIOR']);

/**
 * Authenticated selected-cadet 1:1 scan. All operator and cadet scope comes
 * from current server-side identity, session, and assignment records.
 */
export const verifyOneToOneAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!scannerRoles.has(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
    if (!isLocalBiometricVolunteerEnabled()) {
      res.status(503).json({ success: false, code: 'BIOMETRIC_PROVIDER_NOT_CLEARED', message: 'Biometric attendance is unavailable. Use manual attendance.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    const allowedFields = new Set(['cadetId', 'leaseToken']);
    if (Object.keys(body).some((key) => !allowedFields.has(key))) {
      res.status(400).json({ success: false, code: 'UNEXPECTED_SCAN_FIELDS' }); return;
    }
    const cadetId = typeof body.cadetId === 'string' ? body.cadetId.trim() : '';
    const leaseToken = typeof body.leaseToken === 'string' ? body.leaseToken.trim() : '';
    const files = Array.isArray(req.files) ? req.files as UploadedFrame[] : [];
    if (!cadetId || !leaseToken || files.length !== 3
      || files.some((file) => file.mimetype !== 'image/jpeg' || !Buffer.isBuffer(file.buffer)
        || file.size !== file.buffer.length || file.size === 0 || file.size > 2 * 1024 * 1024)) {
      res.status(400).json({ success: false, code: 'SELECTED_CADET_AND_THREE_JPEG_FRAMES_REQUIRED' }); return;
    }

    // authenticateToken resolves the current user from the database; re-read
    // the role/status at the operation boundary before deriving assignments.
    const operator = await prisma.user.findUnique({
      where: { id: req.user.id }, select: { id: true, role: true, status: true },
    });
    if (!operator || operator.status !== 'ACTIVE' || !scannerRoles.has(operator.role)
      || operator.role !== req.user.role) {
      res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return;
    }

    const scope = await getAttendanceSessionAccessScope(operator.role, operator.id);
    const sessionId = String(req.params.sessionId || '').trim();
    const session = await prisma.trainingSession.findFirst({
      where: { id: sessionId, ...scope.where },
      select: { id: true, date: true, status: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true },
    });
    if (!session) { res.status(404).json({ success: false, code: 'SESSION_NOT_FOUND' }); return; }
    if (session.status !== 'ACTIVE') { res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE' }); return; }
    if (session.activeOperatorId !== operator.id || session.operatorLeaseToken !== leaseToken
      || !session.operatorLockExpiresAt || session.operatorLockExpiresAt <= new Date()) {
      res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE' }); return;
    }
    if (!attendanceCadetInScope(scope.authorizedCadetIds, cadetId)) {
      res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return;
    }
    const eligibleCadets = await getEligibleCadetsForMuster(
      operator.role, operator.id, session.targetPlatoon || 'Unit Contingent', session.date,
    );
    if (!eligibleCadets.some((cadet) => cadet.id === cadetId)) {
      res.status(403).json({ success: false, code: 'CADET_NOT_ELIGIBLE_FOR_SESSION' }); return;
    }

    // Only this explicitly selected ID is passed to the selected-template
    // service. No request field can provide or widen its authorized ID set.
    const verification = await verifySelectedCadetFace({
      cadetId,
      authorizedCadetIds: new Set(scope.authorizedCadetIds ?? []),
      frames: files.map((file) => file.buffer),
    });
    if (!verification.accepted) {
      res.status(422).json({ success: false, code: verification.reason, verified: false }); return;
    }

    await recordVerifiedBiometricAttendance(req, res, {
      cadetId: verification.binding.cadetId,
      confidenceScore: verification.confidence ?? 0,
      providerId: 'local-yunet-sface-minifasnet',
      livenessOutcome: 'ONE_TO_ONE_2_OF_3_PAD_MATCH',
      leaseToken,
      verificationBinding: verification.binding,
    });
  } catch (error: any) {
    if (error?.code === 'P2002') {
      res.status(409).json({ success: false, code: 'ALREADY_MARKED', duplicate: true }); return;
    }
    if (error?.statusCode === 403 || error?.code === 'CADET_OUT_OF_SCOPE') {
      res.status(403).json({ success: false, code: error?.code || 'CADET_OUT_OF_SCOPE' }); return;
    }
    if (error?.statusCode === 404) {
      res.status(404).json({ success: false, code: error?.code || 'ACTIVE_CADET_REQUIRED' }); return;
    }
    if (error?.statusCode === 409) {
      res.status(409).json({ success: false, code: error?.code || 'ACTIVE_ENROLLMENT_REQUIRED' }); return;
    }
    // Keep request frames, template data, and provider exception details out of logs.
    res.status(503).json({ success: false, code: 'FACE_SERVICE_UNAVAILABLE', message: 'Face verification is unavailable. Manual attendance remains available.' });
  }
};
