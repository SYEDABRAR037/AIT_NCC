import { Prisma } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { buildBiometricPayload, decryptProtectedTemplateDescriptor, encryptBiometricPayload, isSyntheticBiometricTemplate, loadBiometricRuntimeConfig, SFACE_DESCRIPTOR_FORMAT } from '../services/biometricCrypto.service';
import { isLocalBiometricVolunteerEnabled, isLocalScanDiagnosticsEnabled, postFrame, replaceLocalGallery } from '../services/localFaceService.client';
import { configuredScanFrameCount, confirmScanFrames } from '../services/biometricConsensus.service';
import { appendLocalFaceMetrics, LocalFaceMetric } from '../services/localFaceMetrics.service';
import { configuredEnrollmentSampleCount, isExpectedEnrollmentPose } from '../services/biometricEnrollmentCapture.service';
import { getAuthorizedCadetIds, getEligibleCadetsForMuster, recordVerifiedBiometricAttendance } from './attendance.controller';
import { getAttendanceSessionAccessScope } from './attendance.controller';

type UploadedFrame = { buffer: Buffer; mimetype: string; size: number };
const challengeStartedAt = new Map<string, number>();
const framesFrom = (req: AuthRequest): UploadedFrame[] => Array.isArray(req.files) ? req.files as UploadedFrame[] : [];
const isOperator = (role: string) => ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(role);
const isCadetSelfEnrollment = (role: string) => role === 'CADET';

function enrollmentSubjectId(req: AuthRequest): string | null {
  if (!req.user) return null;
  if (isCadetSelfEnrollment(req.user.role)) {
    const suppliedId = typeof req.body?.cadetId === 'string' ? req.body.cadetId.trim() : '';
    return suppliedId && suppliedId !== req.user.id ? null : req.user.id;
  }
  return isOperator(req.user.role) ? String(req.body?.cadetId || '').trim() || null : null;
}
const cosine = (left: number[], right: number[]) => {
  let dot = 0; let a = 0; let b = 0;
  for (let i = 0; i < 128; i++) { dot += left[i] * right[i]; a += left[i] ** 2; b += right[i] ** 2; }
  return a > 1e-10 && b > 1e-10 ? dot / Math.sqrt(a * b) : -1;
};

async function requireCurrentScannerLease(req: AuthRequest): Promise<{ sessionId: string; leaseToken: string } | null> {
  if (!req.user || !['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) return null;
  const sessionId = String(req.params.sessionId || '');
  const leaseToken = typeof req.body?.leaseToken === 'string' ? req.body.leaseToken.trim() : '';
  if (!sessionId || !leaseToken) return null;
  const scope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
  const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, ...scope.where },
    select: { id: true, status: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true } });
  if (!session || session.status !== 'ACTIVE' || session.activeOperatorId !== req.user.id
    || session.operatorLeaseToken !== leaseToken || !session.operatorLockExpiresAt || session.operatorLockExpiresAt <= new Date()) return null;
  return { sessionId, leaseToken };
}

function uploadedSample(req: AuthRequest): UploadedFrame | null {
  const file = (req as AuthRequest & { file?: UploadedFrame }).file;
  return file?.mimetype === 'image/jpeg' && file.size <= 2 * 1024 * 1024 ? file : null;
}

function logChallengeFailure(code: string, roundTripMs: number, diagnostics: any = {}): void {
  void appendLocalFaceMetrics([{
    verdict: code,
    detectionScore: diagnostics.detection_score ?? diagnostics.detectionScore ?? null,
    faceWidthPx: diagnostics.face_width_px ?? diagnostics.faceWidthPx ?? null,
    faceHeightPx: diagnostics.face_height_px ?? diagnostics.faceHeightPx ?? null,
    blur: diagnostics.blur_metric ?? diagnostics.blurMetric ?? null,
    livenessScore: diagnostics.liveness_score ?? diagnostics.livenessScore ?? null,
    bestMatchScore: null, margin: null, roundTripMs: Math.max(0, roundTripMs),
    confirmationState: 'ACTIVE_CHALLENGE_REJECTED', blinkState: diagnostics.blink_state ?? code,
  }]).catch(() => undefined);
}

/** Local diagnostics allowlist. Never expose embeddings, face images, or identity data. */
export function safeChallengeDiagnostics(diagnostics: any, verdict: string, roundTripMs: number, blinkState?: string) {
  return {
    verdict: String(diagnostics?.verdict || verdict),
    detectionScore: Number.isFinite(diagnostics?.detection_score) ? diagnostics.detection_score : null,
    faceWidthPx: Number.isFinite(diagnostics?.face_width_px) ? diagnostics.face_width_px : null,
    faceHeightPx: Number.isFinite(diagnostics?.face_height_px) ? diagnostics.face_height_px : null,
    blur: Number.isFinite(diagnostics?.blur_metric) ? diagnostics.blur_metric : null,
    livenessScore: Number.isFinite(diagnostics?.liveness_score) ? diagnostics.liveness_score : null,
    bestMatchScore: Number.isFinite(diagnostics?.confidence) ? diagnostics.confidence : null,
    margin: Number.isFinite(diagnostics?.margin) ? diagnostics.margin : null,
    roundTripMs: Math.max(0, Math.round(roundTripMs)),
    confirmationState: String(diagnostics?.confirmation_state || (verdict.includes('STARTED') ? 'CHALLENGE_STARTED' : 'ACTIVE_CHALLENGE_REJECTED')),
    blinkState: String(diagnostics?.blink_state || blinkState || 'NOT_STARTED'),
  };
}

function enrollmentFailureMessage(code: string): string {
  const messages: Record<string, string> = {
    FACE_BACKLIT: "Face is too dark against the bright background. Face the light; don't sit with a window behind you. Re-enroll in better light.",
    FACE_TOO_DARK: 'Face is too dark. Move to brighter, even lighting and re-enroll.',
    FACE_TOO_FAR: 'Face is too far away. Move closer and re-enroll.',
    FACE_BLURRY: 'The sample is blurry. Hold still, let the camera focus, and re-enroll.',
    FACE_TOO_BRIGHT: 'The face is overexposed. Move away from glare and re-enroll.',
    LOW_QUALITY: 'This sample quality is too low. Re-enroll in better light and hold still.',
    LIVENESS_FAILED: 'Live-presence checks did not pass. Try again in steady lighting.',
    MULTIPLE_FACES: 'More than one face is visible. Ensure only the cadet is in frame.',
    NO_FACE: 'No face was detected. Center your face and re-enroll.',
  };
  return messages[code] || 'A sample did not pass the face quality checks. Re-enroll in better light.';
}

/** Active challenge issuance is server-controlled and bound to the current scanner lease. */
export const startVolunteerActiveLiveness = async (req: AuthRequest, res: Response): Promise<void> => {
  const started = performance.now();
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
    if (!isLocalBiometricVolunteerEnabled()) { res.status(503).json({ success: false, code: 'LOCAL_VOLUNTEER_MODE_REQUIRED' }); return; }
    const file = uploadedSample(req);
    if (!file) { res.status(400).json({ success: false, code: 'SCAN_FRAME_REQUIRED' }); return; }
    const lease = await requireCurrentScannerLease(req);
    if (!lease) { res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Scanner lease expired or belongs to another operator.' }); return; }
    const challenge = await postFrame(`/sessions/${encodeURIComponent(lease.sessionId)}/active-liveness/start`, file.buffer);
    if (challenge.challengeId) {
      const now = performance.now();
      for (const [id, started] of challengeStartedAt) if (now - started > 15_000) challengeStartedAt.delete(id);
      // Start on receipt of the first camera frame; this is the earliest
      // server-clock point available for face-seen-to-persisted diagnostics.
      challengeStartedAt.set(challenge.challengeId, started);
    }
    const diagnostics = safeChallengeDiagnostics(challenge.diagnostics, 'CHALLENGE_STARTED', performance.now() - started, 'PROMPTED');
    void appendLocalFaceMetrics([diagnostics]).catch(() => undefined);
    res.json({ success: true, challengeId: challenge.challengeId, action: challenge.action, windowMs: challenge.windowMs,
      ...(isLocalScanDiagnosticsEnabled() ? { diagnostics } : {}) });
  } catch (error: any) {
    const code = String(error?.message || 'ACTIVE_LIVENESS_UNAVAILABLE');
    logChallengeFailure(code, performance.now() - started, error?.diagnostics);
    const diagnostics = safeChallengeDiagnostics(error?.diagnostics, code, performance.now() - started, code);
    res.status(error?.status || 503).json({ success: false, code, message: activeLivenessMessage(code),
      ...(isLocalScanDiagnosticsEnabled() ? { diagnostics } : {}) });
  }
};

export const observeVolunteerActiveLiveness = async (req: AuthRequest, res: Response): Promise<void> => {
  const started = performance.now();
  const challengeId = String(req.params.challengeId || '');
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
    if (!isLocalBiometricVolunteerEnabled()) { res.status(503).json({ success: false, code: 'LOCAL_VOLUNTEER_MODE_REQUIRED' }); return; }
    const file = uploadedSample(req);
    if (!file || !challengeId) { res.status(400).json({ success: false, code: 'SCAN_FRAME_REQUIRED' }); return; }
    const lease = await requireCurrentScannerLease(req);
    if (!lease) { res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Scanner lease expired or belongs to another operator.' }); return; }
    const result = await postFrame(`/sessions/${encodeURIComponent(lease.sessionId)}/active-liveness/${encodeURIComponent(challengeId)}/frame`, file.buffer);
    const diagnostics = safeChallengeDiagnostics(result.diagnostics, 'CHALLENGE_FRAME', performance.now() - started, result.state);
    void appendLocalFaceMetrics([diagnostics]).catch(() => undefined);
    res.json({ success: true, state: result.state, ...(isLocalScanDiagnosticsEnabled() ? { diagnostics } : {}) });
  } catch (error: any) {
    const code = String(error?.message || 'ACTIVE_LIVENESS_UNAVAILABLE');
    challengeStartedAt.delete(challengeId);
    logChallengeFailure(code, performance.now() - started, error?.diagnostics);
    const diagnostics = safeChallengeDiagnostics(error?.diagnostics, code, performance.now() - started, code);
    res.status(error?.status || 422).json({ success: false, code, message: activeLivenessMessage(code),
      ...(isLocalScanDiagnosticsEnabled() ? { diagnostics } : {}) });
  }
};

function activeLivenessMessage(code: string): string {
  const messages: Record<string, string> = {
    BLINK_NOT_DETECTED: 'No blink detected in time. Please try again.',
    BLINK_TOO_EARLY: 'Blink was too early. Look at the camera, then blink once after the prompt.',
    ACTIVE_CHALLENGE_REQUIRED: 'No active blink challenge was completed. Try the scan again.',
    FACE_CHANGED_DURING_CHALLENGE: 'Face changed during the challenge. One cadet must stay centered.',
    MULTIPLE_FACES: 'More than one face is visible. Scan one cadet at a time.',
    SPOOF_SUSPECTED: 'A spoof may have been detected. No attendance was recorded.',
    NOT_ENROLLED: 'This face is not enrolled for attendance.',
    ACTIVE_LIVENESS_UNAVAILABLE: 'Blink verification is unavailable. Use manual attendance.',
    GALLERY_EMPTY: 'No enrolled cadets are loaded for this attendance session.',
    FACE_NOT_CENTERED: 'Center one face and look toward the camera.',
    FACE_BACKLIT: "Your face is too dark against the bright background. Face the light; don't sit with a window behind you.",
    FACE_TOO_DARK: 'The face is too dark. Move to brighter, even lighting.',
    FACE_TOO_FAR: 'Move closer until the face is large enough in the circle.',
    FACE_BLURRY: 'Hold still and wait for the camera to focus.',
    NO_FACE: 'No face was detected. Center your face in the circle.',
    LOW_QUALITY: 'Face image quality is too low. Improve the lighting and hold still.',
    FACE_QUALITY_SCORE_LOW: 'Sample quality is too low. Re-enroll in better light.',
    MATCH_SCORE_LOW: 'Match score low: the best identity score was below the configured minimum. Improve lighting and focus; thresholds were not reduced.',
    MATCH_MARGIN_LOW: 'Match ambiguous: the score margin was below the configured minimum.',
  };
  return messages[code] || 'Active liveness verification failed. No attendance was recorded.';
}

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

export function summarizeEnrollmentSampleQuality(results: Array<{ quality_score: number }>): { qualityScore: number; sampleQualityScores: number[] } {
  if (!results.length || results.some((result) => !Number.isFinite(result.quality_score) || result.quality_score < 0 || result.quality_score > 1)) {
    throw new Error('ENROLLMENT_SAMPLE_QUALITY_INVALID');
  }
  const sampleQualityScores = results.map((result) => Number(result.quality_score.toFixed(6)));
  return { sampleQualityScores, qualityScore: sampleQualityScores.reduce((sum, score) => sum + score, 0) / sampleQualityScores.length };
}

/** One-frame, local-only capture guidance. Embeddings and image bytes never leave this backend response. */
export const analyzeVolunteerEnrollmentSample = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!isOperator(req.user.role) && !isCadetSelfEnrollment(req.user.role)) { res.status(403).json({ success: false, code: 'ENROLLMENT_FORBIDDEN' }); return; }
    if (!isLocalBiometricVolunteerEnabled()) { res.status(503).json({ success: false, code: 'LOCAL_VOLUNTEER_MODE_REQUIRED' }); return; }
    const sampleCount = configuredEnrollmentSampleCount();
    const frame = (req as AuthRequest & { file?: UploadedFrame }).file;
    const cadetId = enrollmentSubjectId(req);
    if (isCadetSelfEnrollment(req.user.role) && !cadetId) { res.status(403).json({ success: false, code: 'BIOMETRIC_SUBJECT_MISMATCH', message: 'Cadets may enroll only their own face.' }); return; }
    if (!frame || frame.mimetype !== 'image/jpeg' || frame.size > 2 * 1024 * 1024 || !cadetId) {
      res.status(400).json({ success: false, code: 'ENROLLMENT_SAMPLE_REQUIRED' }); return;
    }
    if (!isCadetSelfEnrollment(req.user.role)) {
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    }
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
      res.json({ success: true, accepted, reason: accepted ? null : result.verdict, message: accepted ? undefined : enrollmentFailureMessage(result.verdict), sampleCount, ...diagnostics });
    } catch (error: any) {
      const knownFailureCodes = new Set(['FACE_TOO_DARK', 'FACE_BACKLIT', 'FACE_TOO_FAR', 'FACE_BLURRY', 'FACE_TOO_BRIGHT', 'LOW_QUALITY', 'MULTIPLE_FACES', 'NO_FACE', 'LIVENESS_FAILED', 'MODEL_UNAVAILABLE', 'MODEL_MISSING', 'MODEL_CHECKSUM_INVALID', 'IMAGE_DECODE_FAILED']);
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
    if (!isOperator(req.user.role) && !isCadetSelfEnrollment(req.user.role)) { res.status(403).json({ success: false, code: 'ENROLLMENT_FORBIDDEN' }); return; }
    const sampleCount = configuredEnrollmentSampleCount();
    const cadetId = enrollmentSubjectId(req);
    if (isCadetSelfEnrollment(req.user.role) && !cadetId) { res.status(403).json({ success: false, code: 'BIOMETRIC_SUBJECT_MISMATCH', message: 'Cadets may enroll only their own face.' }); return; }
    const frames = framesFrom(req);
    if (!cadetId || frames.length !== sampleCount || frames.some((frame) => frame.mimetype !== 'image/jpeg' || frame.size > 2 * 1024 * 1024)) {
      res.status(400).json({ success: false, code: 'ENROLLMENT_SAMPLES_REQUIRED', message: `Capture ${sampleCount} valid JPEG samples for the selected cadet.` }); return;
    }
    if (!isCadetSelfEnrollment(req.user.role)) {
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    }
    const cadet = await prisma.user.findFirst({ where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true, fullName: true } });
    if (!cadet) { res.status(404).json({ success: false, code: 'ACTIVE_CADET_REQUIRED' }); return; }
    const consent = await prisma.biometricConsent.findFirst({ where: { subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT', revokedAt: null }, orderBy: { consentedAt: 'desc' } });
    if (!consent || consent.providerType !== 'SUBJECT') { res.status(409).json({ success: false, code: 'ACTIVE_SUBJECT_CONSENT_REQUIRED' }); return; }

    const analyzed = [];
    for (const [sampleIndex, frame] of frames.entries()) {
      const result = await postFrame('/enroll/analyze', frame.buffer);
      if (result.verdict !== 'MATCH' || !Array.isArray(result.embedding) || result.embedding.length !== 128 || !Number.isFinite(result.quality_score)) {
        const code = String(result.verdict || 'ENROLLMENT_ANALYSIS_FAILED');
        res.status(422).json({ success: false, code, message: enrollmentFailureMessage(code) }); return;
      }
      if (!isExpectedEnrollmentPose(sampleIndex, result.pose, sampleCount)) {
        res.status(422).json({ success: false, code: 'ENROLLMENT_POSE_MISMATCH', message: `Sample ${sampleIndex + 1} must be captured looking straight at the camera.` }); return;
      }
      analyzed.push(result);
    }
    const mean = new Array<number>(128).fill(0);
    for (const result of analyzed) for (let i = 0; i < 128; i++) mean[i] += Number(result.embedding[i]) / analyzed.length;
    const norm = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
    const descriptor = mean.map((value) => value / norm);
    const minimumSampleSimilarity = Number(process.env.ENROLL_SAMPLE_MIN ?? '0.60');
    if (analyzed.some((result) => cosine(descriptor, result.embedding) < minimumSampleSimilarity)) {
      res.status(422).json({ success: false, code: 'ENROLLMENT_SAMPLES_INCONSISTENT', message: `The ${sampleCount} samples do not consistently match one face. Retake the samples.` }); return;
    }

    const keyring = loadBiometricRuntimeConfig().keyring;
    const config = loadBiometricRuntimeConfig();
    const payload = buildBiometricPayload(descriptor, cadetId, { id: req.user.id, role: req.user.role }, config, SFACE_DESCRIPTOR_FORMAT);
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = { purpose: consent.purpose, policyVersion: consent.policyVersion, consentedAt: consent.consentedAt.toISOString(), subjectId: cadetId, recordedById: req.user.id, recordedByRole: req.user.role };
    const encrypted = encryptBiometricPayload(payload, cadetId, keyring);
    const { qualityScore, sampleQualityScores } = summarizeEnrollmentSampleQuality(analyzed);
    const enrolledAt = new Date();
    await prisma.$transaction(async (tx) => {
      // Recheck current authorization and the cadet-authored consent at the
      // final write boundary. Revocation during camera capture must win.
      if (isCadetSelfEnrollment(req.user!.role)) {
        if (cadetId !== req.user!.id) throw Object.assign(new Error('BIOMETRIC_SUBJECT_MISMATCH'), { code: 'BIOMETRIC_SUBJECT_MISMATCH' });
      } else {
        const currentScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
        if (!attendanceCadetInScope(currentScope.authorizedCadetIds, cadetId)) {
          throw Object.assign(new Error('CADET_OUT_OF_SCOPE'), { code: 'CADET_OUT_OF_SCOPE' });
        }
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
      const otherTemplates = await tx.biometricTemplate.findMany({ where: { cadetId: { not: cadetId } }, select: { cadetId: true, descriptor: true, registeredBy: true } });
      for (const row of otherTemplates) {
        // PostgreSQL integration fixtures are intentionally encrypted with a
        // test-only key. They are not volunteer templates and must never block
        // or participate in real volunteer duplicate matching.
        if (isSyntheticBiometricTemplate(row)) continue;
        const checked = decryptProtectedTemplateDescriptor(row.descriptor, row.cadetId, keyring);
        if (!checked.ok) throw Object.assign(new Error(checked.code), { code: checked.code, keyId: checked.keyId });
        const existing = checked.descriptor;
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
        create: { cadetId, consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encrypted, providerId: 'local-yunet-sface-minifasnet', qualityScore, sampleQualityScores, enrolledByUserId: req.user!.id, enrolledAt },
        update: { consentGrantId: consent.id, status: 'ENROLLED', encryptedTemplate: encrypted, providerId: 'local-yunet-sface-minifasnet', qualityScore, sampleQualityScores, enrolledByUserId: req.user!.id, enrolledAt, revokedAt: null, failureReason: null },
      });
      await tx.auditLog.create({ data: { actorId: req.user!.id, actorName: req.user!.fullName, action: 'BIOMETRIC_FACE_ENROLLED_LOCAL_VOLUNTEER', targetType: 'BiometricTemplate', targetId: cadetId, details: JSON.stringify({ consentId: consent.id, sampleCount, providerId: 'local-yunet-sface-minifasnet', rawFramesPersisted: false }) } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      res.status(201).json({ success: true, cadetId, enrollmentStatus: 'ENROLLED', sampleCount, enrolledAt, qualityScore, rawFramesPersisted: false, localVolunteerOnly: true });
  } catch (error: any) {
    if (error?.code === 'P2034' || error?.code === 'P2002') { res.status(409).json({ success: false, code: 'ENROLLMENT_CONCURRENT_UPDATE' }); return; }
    if (error?.code === 'POSSIBLE_DUPLICATE_FACE' || error?.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED' || error?.code === 'CADET_OUT_OF_SCOPE' || error?.code === 'ACTIVE_CADET_REQUIRED' || error?.code === 'BIOMETRIC_SUBJECT_MISMATCH') {
      const status = error.code === 'ACTIVE_CADET_REQUIRED' ? 404 : 409;
      res.status(status).json({ success: false, code: error.code, message: error.code === 'POSSIBLE_DUPLICATE_FACE' ? 'This face may already be enrolled to another account. Ask an administrator to review.' : 'Authorization, cadet status, or consent changed before enrollment could be saved.' }); return;
    }
    if (error?.code === 'EXISTING_TEMPLATE_KEY_UNAVAILABLE') {
      const keyId = typeof error.keyId === 'string' ? error.keyId : 'unknown';
      res.status(503).json({ success: false, code: error.code, message: `A saved template uses key ID “${keyId}”, which this local backend does not have. Restore the matching local keyring, or use the guarded cleanup only if that template belongs to a synthetic test cadet. The saved template was kept and enrollment was not saved.` }); return;
    }
    if (error?.code === 'EXISTING_TEMPLATE_FORMAT_UNSUPPORTED') {
      res.status(503).json({ success: false, code: error.code, message: 'A saved template uses an older or unsupported protected format. Restore its compatible local key/configuration or have an administrator review it; no template was changed.' }); return;
    }
    if (error?.code === 'EXISTING_TEMPLATE_INTEGRITY_FAILED') {
      res.status(503).json({ success: false, code: error.code, message: 'A saved template failed its encryption integrity check. Verify the original local keyring; do not delete non-synthetic data. No template was changed.' }); return;
    }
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
    const activeChallengeId = typeof req.body?.activeChallengeId === 'string' ? req.body.activeChallengeId.trim() : '';
    const challengeFirstSeenAt = activeChallengeId ? challengeStartedAt.get(activeChallengeId) : undefined;
    if (activeChallengeId) challengeStartedAt.delete(activeChallengeId);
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
    if (challengeFirstSeenAt !== undefined) firstFaceSeenAt = challengeFirstSeenAt;
    for (const frame of frames) {
      const startedAt = Date.now();
      // Use the submission time of the first frame whose server-side result
      // contains a face. This includes inference and persistence time.
      const frameSubmittedAt = performance.now();
      try {
        const decision = await postFrame(`/sessions/${encodeURIComponent(sessionId)}/verify`, frame.buffer,
          activeChallengeId ? { 'x-active-challenge-id': activeChallengeId } : {});
        decisions.push({ ...decision, activeFailure: decision.reason_code });
        if (firstFaceSeenAt === null && Number.isFinite(decision.face_width_px) && decision.face_width_px > 0) firstFaceSeenAt = frameSubmittedAt;
        frameMetrics.push({ verdict: String(decision.verdict || 'UNKNOWN'), detectionScore: decision.detection_score ?? null,
          faceWidthPx: decision.face_width_px ?? null, faceHeightPx: decision.face_height_px ?? null,
          blur: decision.blur_metric ?? null, livenessScore: decision.liveness_score ?? null,
          bestMatchScore: decision.confidence ?? null, margin: decision.margin ?? null,
          roundTripMs: Date.now() - startedAt, confirmationState: 'AWAITING_FRAME_VOTES', blinkState: activeChallengeId ? 'CHALLENGE_PASSED' : 'NOT_REQUIRED' });
      } catch (error: any) {
        const diagnostic = error?.diagnostics || {};
        if (firstFaceSeenAt === null && Number.isFinite(diagnostic.face_width_px) && diagnostic.face_width_px > 0) firstFaceSeenAt = frameSubmittedAt;
        const verdict = error?.message === 'NO_FACE' ? 'NO_FACE'
          : error?.message === 'MULTIPLE_FACES' ? 'MULTIPLE_FACES'
            : error?.message === 'SPOOF_SUSPECTED' ? 'SPOOF_SUSPECTED'
              : error?.message === 'FACE_CHANGED_DURING_CHALLENGE' ? 'FACE_CHANGED_DURING_CHALLENGE'
                : error?.message === 'BLINK_NOT_DETECTED' ? 'BLINK_NOT_DETECTED'
                  : error?.message === 'ACTIVE_CHALLENGE_REQUIRED' ? 'BLINK_NOT_DETECTED'
                    : error?.message === 'GALLERY_EMPTY' ? 'NOT_ENROLLED'
                      : error?.message === 'FACE_QUALITY_FAILED' ? 'LOW_QUALITY' : 'SERVICE_UNAVAILABLE';
        decisions.push({ verdict, activeFailure: error?.message });
        frameMetrics.push({ verdict, detectionScore: diagnostic.detection_score ?? null,
          faceWidthPx: diagnostic.face_width_px ?? null, faceHeightPx: diagnostic.face_height_px ?? null,
          blur: diagnostic.blur_metric ?? null, livenessScore: diagnostic.liveness_score ?? null,
          bestMatchScore: diagnostic.confidence ?? null, margin: diagnostic.margin ?? null,
          roundTripMs: Date.now() - startedAt, confirmationState: 'FRAME_REJECTED', blinkState: diagnostic.blink_state || (activeChallengeId ? 'CHALLENGE_FAILED' : 'NOT_REQUIRED') });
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
      const activeFailures = decisions.map((decision) => decision.activeFailure);
      const activeCode = ['BLINK_NOT_DETECTED', 'ACTIVE_CHALLENGE_REQUIRED', 'ACTIVE_LIVENESS_UNAVAILABLE', 'BLINK_TOO_EARLY', 'FACE_CHANGED_DURING_CHALLENGE', 'SPOOF_SUSPECTED', 'NOT_ENROLLED', 'NO_FACE', 'MULTIPLE_FACES', 'FACE_NOT_CENTERED', 'FACE_BACKLIT', 'FACE_TOO_DARK', 'FACE_TOO_FAR', 'FACE_BLURRY', 'LOW_QUALITY', 'MATCH_SCORE_LOW', 'MATCH_MARGIN_LOW'].find((value) => activeFailures.includes(value));
      const noRecognizedIdentity = codes.includes('GALLERY_EMPTY') || codes.includes('NOT_ENROLLED');
      const code = activeCode || (noRecognizedIdentity ? 'NOT_ENROLLED' : codes.includes('SPOOF_SUSPECTED') ? 'LIVENESS_FAILED' : codes.includes('LOW_QUALITY') ? 'LOW_QUALITY' : 'NO_2_OF_3_MATCH');
      res.status(422).json({ success: false, code, message: activeCode ? activeLivenessMessage(activeCode) : code === 'NOT_ENROLLED' ? 'No enrolled match was found in this session.' : code === 'LIVENESS_FAILED' ? 'Spoof suspected. No attendance was recorded.' : code === 'LOW_QUALITY' ? activeLivenessMessage(decisions.find((decision) => decision.verdict === 'LOW_QUALITY')?.reason_code || 'LOW_QUALITY') : `No unambiguous majority match across ${expectedFrames} frames. Retry or use manual attendance.`, ...(safeDiagnostics ? { diagnostics: safeDiagnostics } : {}) }); return;
    }
    const cadetId = winner.subjectId;
    if (!attendanceCadetInScope(scope.authorizedCadetIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    const currentEnrollment = await prisma.biometricEnrollment.findFirst({ where: { cadetId, status: 'ENROLLED', revokedAt: null, consent: { is: { revokedAt: null, purpose: 'ATTENDANCE_1_TO_1' } } }, select: { cadetId: true } });
    if (!currentEnrollment) { res.status(409).json({ success: false, code: 'CONSENT_OR_ENROLLMENT_REVOKED' }); return; }
    const medianConfidence = decisions.filter((decision) => decision.matched_subject === cadetId).reduce((sum, decision) => sum + Number(decision.confidence || 0), 0) / winner.votes;
    await recordVerifiedBiometricAttendance(req, res, { cadetId, confidenceScore: medianConfidence, providerId: 'local-yunet-sface-minifasnet', livenessOutcome: `${activeChallengeId ? 'ACTIVE_CHALLENGE_AND_' : ''}${winner.votes}_OF_${expectedFrames}_PAD_MATCH`, leaseToken, ...(firstFaceSeenAt !== null ? { firstFaceSeenAt } : {}), ...(safeDiagnostics ? { localDiagnostics: safeDiagnostics } : {}) });
  } catch (error: any) {
    console.error('scanVolunteerFaceAttendance failed:', error?.message || 'unknown');
    res.status(503).json({ success: false, code: 'FACE_SERVICE_UNAVAILABLE', message: 'Face service is unavailable. Manual attendance remains available.' });
  }
};
