import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { SFACE_DESCRIPTOR_FORMAT, buildBiometricPayload, encryptBiometricPayload, loadBiometricKeyring } from '../services/biometricCrypto.service';
import { analyzeSFaceEnrollmentFrame, isBiometricInferenceRuntimeEnabled, isLocalSFaceServiceReady } from '../services/localFaceService.client';
import { cosineSimilarity, SFACE_ENROLLMENT_SAMPLE_MIN, SFACE_MODEL_NAME, SFACE_MODEL_VERSION } from '../services/sfaceRecognition.service';
import { persistSFaceEnrollmentInTransaction } from '../services/biometricEnrollmentPersistence.service';
import {
  BIOMETRIC_1_TO_N_POLICY_HASH,
  BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
} from '../services/biometricConsentPolicy.service';
import { validateFiveJpegEnrollmentFrames } from '../services/biometricEnrollmentValidation.service';
import { getAttendanceSessionAccessScope, getAuthorizedCadetIds } from './attendance.controller';

type UploadedFrame = { buffer: Buffer; mimetype: string; size: number };
const framesFrom = (req: AuthRequest): UploadedFrame[] => Array.isArray(req.files) ? req.files as UploadedFrame[] : [];
const isEnrollmentOperator = (role: string) => ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(role);
type EnrollmentMode = 'staff-assisted' | 'subject-self-service';

/** Shared server-side YuNet/SFace/MiniFASNet enrollment pipeline. Subject IDs never come from self-service request data. */
const enrollFace = async (req: AuthRequest, res: Response, mode: EnrollmentMode): Promise<void> => {
  const temporaryDescriptors: number[][] = [];
  let enrollmentDescriptor: number[] | null = null;
  const frames = framesFrom(req);
  try {
    if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
    const selfEnrollment = mode === 'subject-self-service';
    if (selfEnrollment ? req.user.role !== 'CADET' : !isEnrollmentOperator(req.user.role)) {
      res.status(403).json({ success: false, code: 'ENROLLMENT_FORBIDDEN' }); return;
    }
    const bodyFields = Object.keys(req.body || {});
    if (selfEnrollment && bodyFields.length > 0) {
      res.status(400).json({ success: false, code: 'SUBJECT_ID_NOT_ACCEPTED', message: 'Self-enrollment derives the cadet identity from the authenticated account.' }); return;
    }
    if (!selfEnrollment && bodyFields.some((field) => !['cadetId'].includes(field))) {
      res.status(400).json({ success: false, code: 'UNEXPECTED_ENROLLMENT_FIELDS' }); return;
    }
    if (!isBiometricInferenceRuntimeEnabled() || !BIOMETRIC_1_TO_N_POLICY_PUBLISHED || !(await isLocalSFaceServiceReady())) {
      res.status(503).json({ success: false, code: 'BIOMETRIC_PROVIDER_NOT_CLEARED', message: 'YuNet/SFace recognition and MiniFASNet PAD are unavailable or uncleared. Manual attendance remains available.' }); return;
    }
    const cadetId = selfEnrollment ? req.user.id : String(req.body?.cadetId || '').trim();
    const frameValidation = validateFiveJpegEnrollmentFrames(frames);
    if (!cadetId || !frameValidation.valid) {
      const code = frameValidation.valid ? 'FIVE_JPEG_SAMPLES_REQUIRED' : frameValidation.code;
      const status = frameValidation.valid ? 400 : frameValidation.status;
      res.status(status).json({ success: false, code, message: 'Capture five distinct valid JPEG samples within the upload limits.' }); return;
    }
    if (!selfEnrollment) {
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, cadetId)) { res.status(403).json({ success: false, code: 'CADET_OUT_OF_SCOPE' }); return; }
    }
    const cadet = await prisma.user.findFirst({ where: { id: cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true, fullName: true } });
    if (!cadet) { res.status(404).json({ success: false, code: 'ACTIVE_CADET_REQUIRED' }); return; }
    const consent = await prisma.biometricConsent.findFirst({ where: {
      subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_N', providerType: 'SUBJECT', revokedAt: null,
      policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION, policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH,
    }, orderBy: { consentedAt: 'desc' } });
    if (!consent) { res.status(409).json({ success: false, code: 'ACTIVE_SUBJECT_CONSENT_REQUIRED' }); return; }
    const existingEnrollment = await prisma.biometricEnrollment.findUnique({
      where: { cadetId },
      select: { id: true, status: true, revokedAt: true },
    });
    if (existingEnrollment?.status === 'ENROLLED' && !existingEnrollment.revokedAt) {
      res.status(409).json({
        success: false,
        code: 'ACTIVE_ENROLLMENT_ALREADY_EXISTS',
        message: 'An active enrollment already exists. Withdraw consent and complete the approved re-enrollment process before capturing again.',
      });
      return;
    }

    const analyzed: Array<{ descriptor: number[]; qualityScore: number }> = [];
    for (const frame of frames) {
      const result = await analyzeSFaceEnrollmentFrame(frame.buffer);
      temporaryDescriptors.push(result.descriptor);
      analyzed.push({ descriptor: result.descriptor, qualityScore: result.qualityScore });
    }
    const mean = new Array<number>(128).fill(0);
    for (const result of analyzed) for (let i = 0; i < 128; i++) mean[i] += result.descriptor[i] / analyzed.length;
    const norm = Math.hypot(...mean);
    if (!Number.isFinite(norm) || norm <= 1e-8) {
      res.status(422).json({ success: false, code: 'SFACE_DESCRIPTOR_INVALID', message: 'The captured samples did not produce a valid SFace template. Retake the samples.' }); return;
    }
    enrollmentDescriptor = mean.map((value) => value / norm);
    const inconsistent = analyzed.some((result) => cosineSimilarity(result.descriptor, enrollmentDescriptor!) < SFACE_ENROLLMENT_SAMPLE_MIN);
    if (inconsistent) {
      res.status(422).json({ success: false, code: 'ENROLLMENT_SAMPLES_INCONSISTENT', message: 'The five samples do not consistently match one face. Retake the samples.' }); return;
    }

    const keyring = loadBiometricKeyring();
    const config = { modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION, consentPolicyVersion: consent.policyVersion };
    const payload = buildBiometricPayload(enrollmentDescriptor, cadetId, { id: req.user.id, role: req.user.role }, config, SFACE_DESCRIPTOR_FORMAT, 'ATTENDANCE_1_TO_N');
    payload.captureStatus = 'SERVER_VERIFIED';
    payload.consent = { purpose: consent.purpose, policyVersion: consent.policyVersion, consentedAt: consent.consentedAt.toISOString(), subjectId: cadetId, recordedById: req.user.id, recordedByRole: req.user.role };
    const encrypted = encryptBiometricPayload(payload, cadetId, keyring);
    const qualityScore = analyzed.reduce((sum, result) => sum + result.qualityScore, 0) / analyzed.length;
    const enrolledAt = new Date();
    await prisma.$transaction(async (tx) => {
      // Recheck current authorization and the cadet-authored consent at the
      // final write boundary. Revocation during camera capture must win.
      if (!selfEnrollment) {
        const currentScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
        if (!attendanceCadetInScope(currentScope.authorizedCadetIds, cadetId)) {
          throw Object.assign(new Error('CADET_OUT_OF_SCOPE'), { code: 'CADET_OUT_OF_SCOPE' });
        }
      } else {
        const currentActor = await tx.user.findFirst({ where: { id: req.user!.id, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } }, select: { id: true } });
        if (!currentActor || currentActor.id !== cadetId) throw Object.assign(new Error('ACTIVE_CADET_REQUIRED'), { code: 'ACTIVE_CADET_REQUIRED' });
      }
      // Do not compare a newly consenting subject against unrelated cadets at
      // enrollment time. That would perform an undisclosed cross-subject
      // identification outside an authorized attendance session. Sample
      // consistency above remains limited to the five captures for this subject.
      await persistSFaceEnrollmentInTransaction(tx, {
        cadetId,
        consentGrantId: consent.id,
        actor: { id: req.user!.id, role: req.user!.role, fullName: req.user!.fullName },
        encryptedTemplate: encrypted,
        qualityScore,
        enrolledAt,
        auditAction: selfEnrollment ? 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT' : 'BIOMETRIC_FACE_ENROLLED_LOCAL_VOLUNTEER',
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ success: true, cadetId, enrollmentStatus: 'ENROLLED', enrolledAt, qualityScore, rawFramesPersisted: false, localVolunteerOnly: true });
  } catch (error: any) {
    if (error?.code === 'P2034' || error?.code === 'P2002') { res.status(409).json({ success: false, code: 'ENROLLMENT_CONCURRENT_UPDATE' }); return; }
    if (error?.code === 'ACTIVE_SUBJECT_CONSENT_REQUIRED' || error?.code === 'ACTIVE_ENROLLMENT_ALREADY_EXISTS' || error?.code === 'CADET_OUT_OF_SCOPE' || error?.code === 'ACTIVE_CADET_REQUIRED') {
      const status = error.code === 'ACTIVE_CADET_REQUIRED' ? 404 : 409;
      res.status(status).json({ success: false, code: error.code, message: 'Authorization, cadet status, or consent changed before enrollment could be saved.' }); return;
    }
    const safeFrameErrors = new Set(['NO_FACE', 'MULTIPLE_FACES', 'LOW_QUALITY', 'FACE_QUALITY_FAILED', 'FRAME_SIZE_INVALID', 'FRAME_DIMENSIONS_INVALID', 'JPEG_INVALID', 'DESCRIPTOR_INVALID', 'SFACE_DESCRIPTOR_INVALID', 'SFACE_ENROLLMENT_RESPONSE_INVALID', 'SPOOF_SUSPECTED']);
    if (safeFrameErrors.has(error?.code)) {
      res.status(422).json({ success: false, code: error.code, message: 'One or more enrollment samples failed server-side face or quality validation. Retake the five samples.' }); return;
    }
    console.error('biometric enrollment failed');
    res.status(503).json({ success: false, code: 'ENROLLMENT_UNAVAILABLE', message: 'Face enrollment is currently unavailable. Use manual attendance.' });
  } finally {
    frames.forEach((frame) => { if (Buffer.isBuffer(frame.buffer)) frame.buffer.fill(0); });
    temporaryDescriptors.forEach((descriptor) => descriptor.fill(0));
    enrollmentDescriptor?.fill(0);
  }
};

/** Staff-selected enrollment is kept on its original endpoint and authorization path. */
export const enrollVolunteerFace = (req: AuthRequest, res: Response): Promise<void> => enrollFace(req, res, 'staff-assisted');

/** Cadet self-enrollment: authenticated subject identity only, with no client subject ID field. */
export const enrollCadetFaceSelf = (req: AuthRequest, res: Response): Promise<void> => enrollFace(req, res, 'subject-self-service');

/**
 * The legacy gallery scan used 1:1 consent records and permissive consensus.
 * Keep its URL reserved for compatibility, but fail closed. The automatic
 * station uses the dedicated 1:N controller and its purpose-specific gates.
 */
export const scanVolunteerFaceAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED' }); return; }
  if (!['PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) { res.status(403).json({ success: false, code: 'SCAN_FORBIDDEN' }); return; }
  res.status(503).json({
    success: false,
    code: 'LEGACY_1_TO_N_SCAN_DISABLED',
    message: 'Use the versioned automatic roster-identification route after 1:N consent, privacy, model, and PAD clearance. Manual attendance remains available.',
  });
};
