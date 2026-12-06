import { Prisma } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { buildBiometricPayload, decryptBiometricPayload, encryptBiometricPayload, loadBiometricRuntimeConfig, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { isLocalBiometricVolunteerEnabled, isLocalScanDiagnosticsEnabled, postFrame, replaceLocalGallery } from '../services/localFaceService.client';
import { configuredScanFrameCount, confirmScanFrames } from '../services/biometricConsensus.service';
import { appendLocalFaceMetrics, LocalFaceMetric } from '../services/localFaceMetrics.service';
import { configuredEnrollmentSampleCount, enrollmentPoseSequence, isExpectedEnrollmentPose } from '../services/biometricEnrollmentCapture.service';
import { getAuthorizedCadetIds, getEligibleCadetsForMuster, recordVerifiedBiometricAttendance } from './attendance.controller';
import { getAttendanceSessionAccessScope } from './attendance.controller';

type UploadedFrame = { buffer: Buffer; mimetype: string; size: number };
const framesFrom = (req: AuthRequest): UploadedFrame[] => Array.isArray(req.files) ? req.files as UploadedFrame[] : [];
const isOperator = (role: string) => ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(role);
const cosine = (left: number[], right: number[]) => {
  let dot = 0; let a = 0; let b = 0;
  for (let i = 0; i < 128; i++) { dot += left[i] * right[i]; a += left[i] ** 2; b += right[i] ** 2; }
  return a > 1e-10 && b > 1e-10 ? dot / Math.sqrt(a * b) : -1;
};

export const safeEnrollmentDiagnostics = (result: any) => ({
  verdict: String(result?.verdict || 'UNKNOWN'),
  detectionScore: Number.isFinite(result?.detection_score ?? result?.detectionScore) ? (result.detection_score ?? result.detectionScore) : null,
  faceWidthPx: Number.isFinite(result?.face_width_px ?? result?.faceWidthPx) ? (result.face_width_px ?? result.faceWidthPx) : null,
  faceHeightPx: Number.isFinite(result?.face_height_px ?? result?.faceHeightPx) ? (result.face_height_px ?? result.faceHeightPx) : null,
  blurMetric: Number.isFinite(result?.blur_metric ?? result?.blurMetric) ? (result.blur_metric ?? result.blurMetric) : null,
  livenessScore: Number.isFinite(result?.liveness_score ?? result?.livenessScore) ? (result.liveness_score ?? result.livenessScore) : null,
  qualityScore: Number.isFinite(result?.quality_score ?? result?.qualityScore) ? (result.quality_score ?? result.qualityScore) : null,
  meanBrightness: Number.isFinite(result?.mean_brightness ?? result?.meanBrightness) ? (result.mean_brightness ?? result.meanBrightness) : null,
  faceAreaRatio: Number.isFinite(result?.face_area_ratio ?? result?.faceAreaRatio) ? (result.face_area_ratio ?? result.faceAreaRatio) : null,
  pose: ['FRONT', 'LEFT', 'RIGHT', 'UP', 'DOWN', 'TURNED_TOO_FAR'].includes(result?.pose) ? result.pose : null,
  poseYaw: Number.isFinite(result?.pose_yaw) ? result.pose_yaw : null,
  posePitch: Number.isFinite(result?.pose_pitch) ? result.pose_pitch : null,
});

/** One-frame, local-only capture guidance. Embeddings and image bytes never leave this backend response. */
export const analyzeVolunteerEnrollmentSample = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!isOperator(req.user.role)) { res.status(403).json({ success: false, code: 'ENROLLMENT_FORBIDDEN' }); return; }
    if (!isLocalBiometricVolunteerEnabled()) { res.status(503).json({ success: false, code: 'LOCAL_VOLUNTEER_MODE_REQUIRED' }); return; }
    const sampleCount = configuredEnrollmentSampleCount();
    const frame = (req as AuthRequest & { file?: UploadedFrame }).file;
    const cadetId = String(req.body?.cadetId || '').trim();
    if (!frame || frame.mimetype !== 'image/jpeg' || frame.size > 2 * 1024 * 1024 || !cadetId) {
      res.status(400).json({ success: false, code: 'ENROLLMENT_SAMPLE_REQUIRED' }); return;
    }
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    if (!attendanceCadetInScope(authorizedIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    const cadet = await prisma.user.findFirst({ where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true } });
    if (!cadet) { res.status(404).json({ success: false, code: 'ACTIVE_CADET_REQUIRED' }); return; }
    const consent = await prisma.biometricConsent.findFirst({
      where: { subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT', revokedAt: null },
      select: { id: true },
    });
    if (!consent) { res.status(409).json({ success: false, code: 'ACTIVE_SUBJECT_CONSENT_REQUIRED' }); return; }

    try {
      const result = await postFrame('/enroll/analyze', frame.buffer);
      const diagnostics = safeEnrollmentDiagnostics(result);
      const accepted = result.verdict === 'MATCH';
      res.json({ success: true, accepted, reason: accepted ? null : result.verdict, sampleCount, ...diagnostics });
    } catch (error: any) {
      const knownFailureCodes = new Set(['FACE_TOO_DARK', 'FACE_BACKLIT', 'FACE_TOO_FAR', 'FACE_BLURRY', 'FACE_TOO_BRIGHT', 'MULTIPLE_FACES', 'NO_FACE', 'LIVENESS_FAILED', 'MODEL_UNAVAILABLE', 'MODEL_MISSING', 'MODEL_CHECKSUM_INVALID', 'IMAGE_DECODE_FAILED']);
      const reason = knownFailureCodes.has(error?.message) ? error.message : 'FACE_SERVICE_UNAVAILABLE';
      const diagnostics = safeEnrollmentDiagnostics({ ...error?.diagnostics, verdict: reason });
      res.json({ success: true, accepted: false, reason, ...diagnostics });
    }
  } catch (error: any) {
    console.error('analyzeVolunteerEnrollmentSample failed:', error?.message || 'unknown');
    res.status(503).json({ success: false, code: 'ENROLLMENT_ANALYSIS_UNAVAILABLE' });
  }
};

/** Staff-mediated capture; consent is an existing cadet-authored grant. */
export const enrollVolunteerFace = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!isOperator(req.user.role)) { res.status(403).json({ success: false, code: 'ENROLLMENT_FORBIDDEN' }); return; }
    const sampleCount = configuredEnrollmentSampleCount();
    const cadetId = String(req.body?.cadetId || '').trim();
    const frames = framesFrom(req);
    if (!cadetId || frames.length !== sampleCount || frames.some((frame) => frame.mimetype !== 'image/jpeg' || frame.size > 2 * 1024 * 1024)) {
      res.status(400).json({ success: false, code: 'ENROLLMENT_SAMPLES_REQUIRED', message: `Capture ${sampleCount} valid JPEG samples for the selected cadet.` }); return;
    }
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    if (!attendanceCadetInScope(authorizedIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    const cadet = await prisma.user.findFirst({ where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true, fullName: true } });
    if (!cadet) { res.status(404).json({ success: false, code: 'ACTIVE_CADET_REQUIRED' }); return; }
    const consent = await prisma.biometricConsent.findFirst({ where: { subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT', revokedAt: null }, orderBy: { consentedAt: 'desc' } });
    if (!consent || consent.providerType !== 'SUBJECT') { res.status(409).json({ success: false, code: 'ACTIVE_SUBJECT_CONSENT_REQUIRED' }); return; }

    const analyzed = [];
    for (const [sampleIndex, frame] of frames.entries()) {
      const result = await postFrame('/enroll/analyze', frame.buffer);
      if (result.verdict !== 'MATCH' || !Array.isArray(result.embedding) || result.embedding.length !== 128 || !Number.isFinite(result.quality_score)) {
        res.status(422).json({ success: false, code: result.verdict || 'ENROLLMENT_ANALYSIS_FAILED', message: 'A sample failed face quality or liveness checks.' }); return;
      }
      const requiredPoses = enrollmentPoseSequence(sampleCount);
      if (!isExpectedEnrollmentPose(sampleIndex, result.pose, sampleCount)) {
        res.status(422).json({ success: false, code: 'ENROLLMENT_POSE_MISMATCH', message: `Sample ${sampleIndex + 1} must use the prompted ${requiredPoses[sampleIndex].toLowerCase()} pose.` }); return;
      }
      analyzed.push(result);
    }
    const mean = new Array<number>(128).fill(0);
    for (const result of analyzed) for (let i = 0; i < 128; i++) mean[i] += Number(result.embedding[i]) / analyzed.length;
    const norm = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
    const descriptor = mean.map((value) => value / norm);
    const minimumSampleSimilarity = Number(process.env.ENROLL_SAMPLE_MIN ?? '0.60');
    if (analyzed.some((result) => cosine(descriptor, result.embedding) < minimumSampleSimilarity)) {
      res.status(422).json({ success: false, code: 'ENROLLMENT_SAMPLES_INCONSISTENT', message: 'The five samples do not consistently match one face. Retake the samples.' }); return;
    }

    const keyring = loadBiometricRuntimeConfig().keyring;
    const config = loadBiometricRuntimeConfig();
    const payload = buildBiometricPayload(descriptor, cadetId, { id: req.user.id, role: req.user.role }, config, SFACE_DESCRIPTOR_FORMAT);
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = { purpose: consent.purpose, policyVersion: consent.policyVersion, consentedAt: consent.consentedAt.toISOString(), subjectId: cadetId, recordedById: req.user.id, recordedByRole: req.user.role };
    const encrypted = encryptBiometricPayload(payload, cadetId, keyring);
    const qualityScore = analyzed.reduce((sum, result) => sum + Number(result.quality_score), 0) / analyzed.length;
    const enrolledAt = new Date();
    await prisma.$transaction(async (tx) => {
      // Recheck current authorization and the cadet-authored consent at the
      // final write boundary. Revocation during camera capture must win.
      const currentScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      if (!attendanceCadetInScope(currentScope.authorizedCadetIds, cadetId)) {
        throw Object.assign(new Error('CADET_OUT_OF_SCOPE'), { code: 'CADET_OUT_OF_SCOPE' });
      }
      const currentCadet = await tx.user.findFirst({ where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true } });
      if (!currentCadet) throw Object.assign(new Error('ACTIVE_CADET_REQUIRED'), { code: 'ACTIVE_CADET_REQUIRED' });
      const currentConsent = await tx.biometricConsent.findFirst({
        where: { id: consent.id, subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT', revokedAt: null },
        select: { id: true },
      });
      if (!currentConsent) throw Object.assign(new Error('ACTIVE_SUBJECT_CONSENT_REQUIRED'), { code: 'ACTIVE_SUBJECT_CONSENT_REQUIRED' });

      // Keep the duplicate scan in the serializable transaction so concurrent
      // enrollments cannot both pass a stale preflight read.
      const otherTemplates = await tx.biometricTemplate.findMany({ where: { cadetId: { not: cadetId } }, select: { cadetId: true, descriptor: true } });
      for (const row of otherTemplates) {
        let existing: number[];
        try { existing = decryptBiometricPayload(row.descriptor, row.cadetId, keyring).descriptor; }
        catch { throw Object.assign(new Error('EXISTING_TEMPLATE_UNREADABLE'), { code: 'EXISTING_TEMPLATE_UNREADABLE' }); }
        if (cosine(descriptor, existing) >= Number(process.env.ENROLL_DUPLICATE_MIN ?? '0.68')) {
          throw Object.assign(new Error('POSSIBLE_DUPLICATE_FACE'), { code: 'POSSIBLE_DUPLICATE_FACE' });
        }
      }
      await tx.biometricTemplate.upsert({
        where: { cadetId },
        create: { cadetId, descriptor: encrypted, photoSnapshot: null, qualityScore, registeredBy: `SERVER_ENROLLED:${req.user!.role}`, registeredAt: enrolledAt },
        update: { descriptor: encrypted, photoSnapshot: null, qualityScore, registeredBy: `SERVER_ENROLLED:${req.user!.role}`, registeredAt: enrolledAt },
      });
      await tx.biometricEnrollment.upsert({
        where: { cadetId },
        create: { cadetId, consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encrypted, providerId: 'local-yunet-sface-minifasnet', qualityScore, enrolledByUserId: req.user!.id, enrolledAt },
        update: { consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encrypted, providerId: 'local-yunet-sface-minifasnet', qualityScore, enrolledByUserId: req.user!.id, enrolledAt, revokedAt: null, failureReason: null },
      });
      await tx.auditLog.create({ data: { actorId: req.user!.id, actorName: req.user!.fullName, action: 'BIOMETRIC_FACE_ENROLLED_LOCAL_VOLUNTEER', targetType: 'BiometricTemplate', targetId: cadetId, details: JSON.stringify({ consentId: consent.id, sampleCount, providerId: 'local-yunet-sface-minifasnet', rawFramesPersisted: false }) } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      res.status(201).json({ success: true, cadetId, enrollmentStatus: 'ENROLLED', sampleCount, enrolledAt, qualityScore, rawFramesPersisted: false, localVolunteerOnly: true });
  } catch (error: any) {
    if (error?.code === 'P2034' || error?.code === 'P2002') { res.status(409).json({ success: false, code: 'ENROLLMENT_CONCURRENT_UPDATE' }); return; }
    if (error?.code === 'POSSIBLE_DUPLICATE_FACE' || error?.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED' || error?.code === 'CADET_OUT_OF_SCOPE' || error?.code === 'ACTIVE_CADET_REQUIRED') {
      const status = error.code === 'ACTIVE_CADET_REQUIRED' ? 404 : 409;
      res.status(status).json({ success: false, code: error.code, message: error.code === 'POSSIBLE_DUPLICATE_FACE' ? 'This face may already be enrolled to another account. Ask an administrator to review.' : 'Authorization, cadet status, or consent changed before enrollment could be saved.' }); return;
    }
    if (error?.code === 'EXISTING_TEMPLATE_UNREADABLE') { res.status(503).json({ success: false, code: error.code, message: 'Existing protected templates could not be checked safely.' }); return; }
    console.error('enrollVolunteerFace failed:', error?.message || 'unknown');
    res.status(503).json({ success: false, code: 'ENROLLMENT_UNAVAILABLE', message: 'Face enrollment is currently unavailable. Use manual attendance.' });
  }
};

/** Three independent server PAD/match decisions; only a 2-of-3 identity vote writes attendance. */
export const scanVolunteerFaceAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
    const frames = framesFrom(req);
    const expectedFrames = configuredScanFrameCount();
    if (frames.length !== expectedFrames || frames.some((frame) => frame.mimetype !== 'image/jpeg' || frame.size > 2 * 1024 * 1024)) { res.status(400).json({ success: false, code: 'SCAN_FRAMES_REQUIRED', message: `Capture ${expectedFrames} valid JPEG frames.` }); return; }
    const sessionId = String(req.params.sessionId || '');
    const leaseToken = typeof req.body?.leaseToken === 'string' ? req.body.leaseToken.trim() : '';
    if (!leaseToken) { res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Acquire scanner control before using face attendance.' }); return; }
    const scope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, ...scope.where }, select: { id: true, status: true, date: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true } });
    if (!session) { res.status(404).json({ success: false, code: 'SESSION_NOT_FOUND' }); return; }
    if (session.status !== 'ACTIVE') { res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE' }); return; }
    if (session.activeOperatorId !== req.user.id || session.operatorLeaseToken !== leaseToken || !session.operatorLockExpiresAt || session.operatorLockExpiresAt <= new Date()) {
      res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Scanner lease is expired or belongs to another operator. Re-acquire scanner control.' }); return;
    }
    const authorizedRoster = await getEligibleCadetsForMuster(req.user.role, req.user.id, session.targetPlatoon || 'Unit Contingent', session.date);
    const rosterIds = authorizedRoster.map((cadet) => cadet.id);
    const enrollments = rosterIds.length ? await prisma.biometricEnrollment.findMany({
      where: { cadetId: { in: rosterIds }, status: 'ENROLLED', revokedAt: null, consent: { is: { revokedAt: null, purpose: 'ATTENDANCE_1_TO_1' } } },
      select: { cadetId: true },
    }) : [];
    const enrolledIds = enrollments.map((row) => row.cadetId);
    const templates = enrolledIds.length ? await prisma.biometricTemplate.findMany({ where: { cadetId: { in: enrolledIds } }, select: { cadetId: true, descriptor: true } }) : [];
    await replaceLocalGallery(sessionId, templates);
    const decisions: any[] = [];
    const frameMetrics: LocalFaceMetric[] = [];
    const diagnosticsEnabled = isLocalScanDiagnosticsEnabled();
    let firstFaceSeenAt: number | null = null;
    for (const frame of frames) {
      const startedAt = Date.now();
      try {
        const decision = await postFrame(`/sessions/${encodeURIComponent(sessionId)}/verify`, frame.buffer);
        decisions.push(decision);
        if (firstFaceSeenAt === null && Number.isFinite(decision.face_width_px) && decision.face_width_px > 0) firstFaceSeenAt = performance.now();
        frameMetrics.push({ verdict: String(decision.verdict || 'UNKNOWN'), detectionScore: decision.detection_score ?? null,
          faceWidthPx: decision.face_width_px ?? null, faceHeightPx: decision.face_height_px ?? null,
          blur: decision.blur_metric ?? null, livenessScore: decision.liveness_score ?? null,
          bestMatchScore: decision.confidence ?? null, margin: decision.margin ?? null,
          roundTripMs: Date.now() - startedAt, confirmationState: 'AWAITING_FRAME_VOTES' });
      } catch (error: any) {
        const diagnostic = error?.diagnostics || {};
        if (firstFaceSeenAt === null && Number.isFinite(diagnostic.face_width_px) && diagnostic.face_width_px > 0) firstFaceSeenAt = performance.now();
        const verdict = error?.message === 'NO_FACE' ? 'NO_FACE'
          : error?.message === 'MULTIPLE_FACES' ? 'MULTIPLE_FACES'
            : error?.message === 'FACE_QUALITY_FAILED' ? 'LOW_QUALITY' : 'SERVICE_UNAVAILABLE';
        decisions.push({ verdict });
        frameMetrics.push({ verdict, detectionScore: diagnostic.detection_score ?? null,
          faceWidthPx: diagnostic.face_width_px ?? null, faceHeightPx: diagnostic.face_height_px ?? null,
          blur: diagnostic.blur_metric ?? null, livenessScore: diagnostic.liveness_score ?? null,
          bestMatchScore: diagnostic.confidence ?? null, margin: diagnostic.margin ?? null,
          roundTripMs: Date.now() - startedAt, confirmationState: 'FRAME_REJECTED' });
      }
    }
    const winner = confirmScanFrames(decisions);
    const requiredVotes = Math.floor(expectedFrames / 2) + 1;
    for (let index = 0; index < decisions.length; index++) {
      const subject = decisions[index].matched_subject;
      const votes = subject ? decisions.filter((decision) => decision.verdict === 'MATCH' && decision.matched_subject === subject).length : 0;
      frameMetrics[index].confirmationState = `${votes}/${requiredVotes}_VOTES`;
    }
    const safeDiagnostics = diagnosticsEnabled ? frameMetrics : undefined;
    if (!winner) {
      try { await appendLocalFaceMetrics(frameMetrics); } catch { /* local diagnostic storage must not affect attendance writes */ }
      const codes = decisions.map((decision) => decision.verdict);
      const code = codes.includes('SPOOF_SUSPECTED') ? 'LIVENESS_FAILED' : codes.includes('LOW_QUALITY') ? 'LOW_QUALITY' : 'NO_2_OF_3_MATCH';
      res.status(422).json({ success: false, code, message: code === 'LIVENESS_FAILED' ? 'Unable to verify live presence. Use manual attendance if needed.' : `No unambiguous majority match across ${expectedFrames} frames. Retry or use manual attendance.`, ...(safeDiagnostics ? { diagnostics: safeDiagnostics } : {}) }); return;
    }
    const cadetId = winner.subjectId;
    if (!attendanceCadetInScope(scope.authorizedCadetIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    const currentEnrollment = await prisma.biometricEnrollment.findFirst({ where: { cadetId, status: 'ENROLLED', revokedAt: null, consent: { is: { revokedAt: null, purpose: 'ATTENDANCE_1_TO_1' } } }, select: { cadetId: true } });
    if (!currentEnrollment) { res.status(409).json({ success: false, code: 'CONSENT_OR_ENROLLMENT_REVOKED' }); return; }
    const medianConfidence = decisions.filter((decision) => decision.matched_subject === cadetId).reduce((sum, decision) => sum + Number(decision.confidence || 0), 0) / winner.votes;
    await recordVerifiedBiometricAttendance(req, res, { cadetId, confidenceScore: medianConfidence, providerId: 'local-yunet-sface-minifasnet', livenessOutcome: `${winner.votes}_OF_${expectedFrames}_PAD_MATCH`, leaseToken, ...(firstFaceSeenAt !== null ? { firstFaceSeenAt } : {}), ...(safeDiagnostics ? { localDiagnostics: safeDiagnostics } : {}) });
  } catch (error: any) {
    console.error('scanVolunteerFaceAttendance failed:', error?.message || 'unknown');
    res.status(503).json({ success: false, code: 'FACE_SERVICE_UNAVAILABLE', message: 'Face service is unavailable. Manual attendance remains available.' });
  }
};
