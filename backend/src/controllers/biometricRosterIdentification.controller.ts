import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import {
  loadBiometricKeyring,
} from '../services/biometricCrypto.service';
import {
  identifySFaceRosterFrames,
  isBiometricInferenceRuntimeEnabled,
  isLocalSFaceServiceReady,
} from '../services/localFaceService.client';
import { evaluateParsedRosterIdentificationConsensus, parseRosterFrameDecision, RosterFrameDecision } from '../services/biometricRosterIdentification.service';
import { loadSFaceRosterTemplates } from '../services/biometricSFaceRosterTemplates.service';
import { BIOMETRIC_1_TO_N_POLICY_PUBLISHED } from '../services/biometricConsentPolicy.service';
import { SFACE_PROVIDER_ID } from '../services/sfaceRecognition.service';
import { getAttendanceSessionAccessScope, getEligibleCadetsForMuster, recordVerifiedBiometricAttendance } from './attendance.controller';

type UploadedFrame = { buffer: Buffer; mimetype: string; size: number };
const scannerRoles = new Set(['SENIOR', 'PLATOON_SENIOR']);

/**
 * Authenticated, automatic session-roster identification. The browser submits
 * only the lease and three frames; identity scope and the ephemeral gallery
 * are derived exclusively from current server records.
 */
export const identifyAndMarkAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  const temporaryFrames: Buffer[] = [];
  const temporaryTemplates: number[][] = [];
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!scannerRoles.has(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
    if (!isBiometricInferenceRuntimeEnabled() || !BIOMETRIC_1_TO_N_POLICY_PUBLISHED) {
      res.status(503).json({ success: false, code: 'BIOMETRIC_PROVIDER_NOT_CLEARED', message: 'Automatic roster identification is unavailable. Use manual attendance.' }); return;
    }
    if (!(await isLocalSFaceServiceReady())) {
      res.status(503).json({ success: false, code: 'BIOMETRIC_PROVIDER_NOT_CLEARED', message: 'YuNet/SFace recognition or MiniFASNet PAD is unavailable or uncleared. Use manual attendance.' }); return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    if (Object.keys(body).some((key) => key !== 'leaseToken')) {
      res.status(400).json({ success: false, code: 'UNEXPECTED_SCAN_FIELDS' }); return;
    }
    const leaseToken = typeof body.leaseToken === 'string' ? body.leaseToken.trim() : '';
    const files = Array.isArray(req.files) ? req.files as UploadedFrame[] : [];
    for (const file of files) if (Buffer.isBuffer(file.buffer)) temporaryFrames.push(file.buffer);
    if (!leaseToken || files.length !== 3 || files.some((file) => file.mimetype !== 'image/jpeg'
      || !Buffer.isBuffer(file.buffer) || file.size !== file.buffer.length || file.size === 0 || file.size > 2 * 1024 * 1024)) {
      res.status(400).json({ success: false, code: 'THREE_JPEG_FRAMES_AND_LEASE_REQUIRED' }); return;
    }

    const operator = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, role: true, status: true } });
    if (!operator || operator.status !== 'ACTIVE' || !scannerRoles.has(operator.role) || operator.role !== req.user.role) {
      res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return;
    }
    const sessionId = String(req.params.sessionId || '').trim();
    const scope = await getAttendanceSessionAccessScope(operator.role, operator.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: sessionId, ...scope.where },
      select: { id: true, status: true, date: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true },
    });
    if (!session) { res.status(404).json({ success: false, code: 'SESSION_NOT_FOUND' }); return; }
    if (session.status !== 'ACTIVE') { res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE' }); return; }
    if (session.activeOperatorId !== operator.id || session.operatorLeaseToken !== leaseToken
      || !session.operatorLockExpiresAt || session.operatorLockExpiresAt <= new Date()) {
      res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE' }); return;
    }

    const eligible = await getEligibleCadetsForMuster(operator.role, operator.id, session.targetPlatoon || 'Unit Contingent', session.date);
    const eligibleIds = eligible.map((cadet) => cadet.id);
    if (!eligibleIds.length) { res.status(409).json({ success: false, code: 'BIOMETRIC_ROSTER_EMPTY' }); return; }
    if (eligibleIds.length > 1000) { res.status(409).json({ success: false, code: 'BIOMETRIC_ROSTER_TOO_LARGE' }); return; }
    const keyring = loadBiometricKeyring();
    const roster = await loadSFaceRosterTemplates(prisma, eligibleIds, keyring);
    const { enrollments, templates: rosterTemplates, bindingByCadet } = roster;
    temporaryTemplates.push(...rosterTemplates.map((template) => template.descriptor));
    if (!roster.candidateEnrollmentCount || roster.candidateEnrollmentCount > 1000) {
      res.status(409).json({ success: false, code: roster.candidateEnrollmentCount ? 'BIOMETRIC_ROSTER_TOO_LARGE' : 'NO_ELIGIBLE_ENROLLMENTS', message: 'No eligible enrolled cadets are available for biometric attendance. Use manual attendance.' }); return;
    }
    if (!rosterTemplates.length) { res.status(409).json({ success: false, code: 'NO_VALID_ELIGIBLE_ENROLLMENTS' }); return; }

    // Gallery, frames, and inference are one atomic service request. The
    // Python service retains no process/session gallery between scans.
    const inference = await identifySFaceRosterFrames(rosterTemplates.map((template) => ({
      cadetId: template.cadetId,
      embedding: template.descriptor,
    })), files.map((frame) => frame.buffer));
    // Validate the runtime response here as well as in the HTTP client. This
    // keeps the controller fail-closed if its dependency is replaced or a
    // malformed result crosses an internal boundary.
    if (!inference || !Array.isArray(inference.results) || inference.results.length !== 3) {
      throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
    }
    const decisions: RosterFrameDecision[] = inference.results.map(parseRosterFrameDecision);
    const consensus = evaluateParsedRosterIdentificationConsensus(decisions);
    if (!consensus.accepted) {
      const verdicts = decisions.map((decision) => decision.verdict);
      const code = consensus.reason === 'SPOOF_VETO' ? 'SPOOF_SUSPECTED'
        : consensus.reason === 'INVALID_RESPONSE' ? 'FACE_SERVICE_RESPONSE_INVALID'
          : verdicts.includes('MULTIPLE_FACES') ? 'MULTIPLE_FACES'
            : verdicts.includes('LOW_QUALITY') ? 'LOW_QUALITY'
              : verdicts.includes('NO_FACE') ? 'NO_FACE'
                : verdicts.includes('GALLERY_EMPTY') || verdicts.includes('MODEL_UNAVAILABLE') || verdicts.includes('SERVICE_UNAVAILABLE')
                  ? 'PROVIDER_UNAVAILABLE' : 'UNKNOWN_OR_AMBIGUOUS_FACE';
      res.status(422).json({ success: false, code, verified: false, message: 'The scan could not safely identify one eligible cadet. Retry or use manual attendance.' }); return;
    }
    if (!attendanceCadetInScope(scope.authorizedCadetIds, consensus.cadetId)) {
      res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return;
    }
    const binding = bindingByCadet.get(consensus.cadetId);
    const enrolled = enrollments.find((item) => item.cadetId === consensus.cadetId);
    if (!binding || !enrolled?.consentGrantId) { res.status(409).json({ success: false, code: 'CONSENT_OR_ENROLLMENT_REVOKED' }); return; }

    await recordVerifiedBiometricAttendance(req, res, {
      cadetId: consensus.cadetId,
      confidenceScore: consensus.confidence,
      providerId: SFACE_PROVIDER_ID,
      livenessOutcome: `SFACE_ROSTER_1_TO_N_${consensus.votes}_OF_3_PAD_MATCH`,
      leaseToken,
      requiredCadetStatus: 'ACTIVE',
      verificationBinding: {
        cadetId: consensus.cadetId,
        enrollmentId: binding.enrollmentId,
        consentGrantId: binding.consentGrantId,
        encryptedTemplateSha256: binding.encryptedTemplateSha256,
        purpose: 'ATTENDANCE_1_TO_N',
        providerId: binding.providerId,
        modelName: binding.modelName,
        modelVersion: binding.modelVersion,
        descriptorFormat: binding.descriptorFormat,
        policyVersion: binding.policyVersion,
        policyTextHash: binding.policyTextHash,
      },
    });
  } catch (error: any) {
    if (error?.message === 'ROSTER_FRAME_RESPONSE_INVALID') {
      res.status(503).json({ success: false, code: 'FACE_SERVICE_RESPONSE_INVALID', verified: false }); return;
    }
    if (error?.code === 'P2002') { res.status(409).json({ success: false, code: 'ALREADY_MARKED', duplicate: true }); return; }
    if (error?.code === 'ALREADY_MARKED') { res.status(409).json({ success: false, code: 'ALREADY_MARKED', duplicate: true }); return; }
    if (error?.code === 'STALE_OPERATOR_LEASE') { res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE' }); return; }
    if (error?.code === 'SESSION_NOT_ACTIVE') { res.status(409).json({ success: false, code: 'SESSION_CLOSED' }); return; }
    if (error?.code === 'NOT_ELIGIBLE' || error?.code === 'SESSION_NOT_VISIBLE') { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    if (error?.code === 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED') { res.status(409).json({ success: false, code: 'CONSENT_OR_ENROLLMENT_REVOKED' }); return; }
    // Keep frames, decrypted templates, and provider payloads out of logs.
    res.status(503).json({ success: false, code: 'FACE_SERVICE_UNAVAILABLE', message: 'Automatic face attendance is unavailable. Manual attendance remains available.' });
  } finally {
    temporaryFrames.forEach((frame) => frame.fill(0));
    temporaryTemplates.forEach((template) => template.fill(0));
  }
};
