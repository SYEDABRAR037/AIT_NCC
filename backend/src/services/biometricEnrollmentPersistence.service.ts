import { Prisma } from '@prisma/client';
import { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_VERSION } from './biometricConsentPolicy.service';
import { FACE_API_PROVIDER_ID, FACE_API_MODEL_NAME, FACE_API_MODEL_VERSION } from './legacyFaceApiMetadata.service';
import { BIOMETRIC_DESCRIPTOR_FORMAT } from './biometricCrypto.service';
import { lockBiometricSubjectLifecycle } from './biometricLifecycleLock.service';
import { SFACE_DESCRIPTOR_FORMAT } from './biometricCrypto.service';
import { SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID } from './sfaceRecognition.service';

export interface PersistServerEnrollmentInput {
  cadetId: string;
  consentGrantId: string;
  actor: { id: string; role: string; fullName: string };
  encryptedTemplate: string;
  qualityScore: number;
  enrolledAt: Date;
  auditAction: 'BIOMETRIC_FACE_ENROLLED_BY_SUBJECT' | 'BIOMETRIC_FACE_ENROLLED_LOCAL_VOLUNTEER';
  providerId: string;
  modelName: string;
  modelVersion: string;
  descriptorFormat: string;
}

export type PersistFaceApiEnrollmentInput = Omit<PersistServerEnrollmentInput, 'providerId' | 'modelName' | 'modelVersion' | 'descriptorFormat'>;

const stateError = (code: string): Error => Object.assign(new Error(code), { code });

/**
 * Persist a server-created provider-bound template inside the caller's Serializable
 * transaction. HTTP/provider gates and image inference stay in the caller;
 * this function is exported so persistence can be exercised against a real,
 * isolated PostgreSQL database without opening those gates.
 */
export async function persistServerEnrollmentInTransaction(
  tx: Prisma.TransactionClient,
  input: PersistServerEnrollmentInput,
): Promise<void> {
  if (!(await lockBiometricSubjectLifecycle(tx, input.cadetId))) {
    throw stateError('ACTIVE_CADET_REQUIRED');
  }

  const cadet = await tx.user.findFirst({
    where: { id: input.cadetId, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
    select: { id: true },
  });
  if (!cadet) throw stateError('ACTIVE_CADET_REQUIRED');

  const consent = await tx.biometricConsent.findFirst({
    where: {
      id: input.consentGrantId,
      subjectCadetId: input.cadetId,
      purpose: 'ATTENDANCE_1_TO_N',
      providerType: 'SUBJECT',
      revokedAt: null,
      policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
      policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH,
    },
    select: { id: true },
  });
  if (!consent) throw stateError('ACTIVE_SUBJECT_CONSENT_REQUIRED');

  const existing = await tx.biometricEnrollment.findUnique({
    where: { cadetId: input.cadetId },
    select: { status: true, revokedAt: true },
  });
  if (existing?.status === 'ENROLLED' && !existing.revokedAt) {
    throw stateError('ACTIVE_ENROLLMENT_ALREADY_EXISTS');
  }

  await tx.biometricTemplate.upsert({
    where: { cadetId: input.cadetId },
    create: {
      cadetId: input.cadetId,
      descriptor: input.encryptedTemplate,
      photoSnapshot: null,
      qualityScore: input.qualityScore,
      registeredBy: `SERVER_ENROLLED:${input.actor.role}`,
      registeredAt: input.enrolledAt,
    },
    update: {
      descriptor: input.encryptedTemplate,
      photoSnapshot: null,
      qualityScore: input.qualityScore,
      registeredBy: `SERVER_ENROLLED:${input.actor.role}`,
      registeredAt: input.enrolledAt,
    },
  });
  await tx.biometricEnrollment.upsert({
    where: { cadetId: input.cadetId },
    create: {
      cadetId: input.cadetId,
      consentGrantId: consent.id,
      status: 'ENROLLED',
      encryptedTemplate: input.encryptedTemplate,
      providerId: input.providerId,
      qualityScore: input.qualityScore,
      enrolledByUserId: input.actor.id,
      enrolledAt: input.enrolledAt,
    },
    update: {
      consentGrantId: consent.id,
      status: 'ENROLLED',
      encryptedTemplate: input.encryptedTemplate,
      providerId: input.providerId,
      qualityScore: input.qualityScore,
      enrolledByUserId: input.actor.id,
      enrolledAt: input.enrolledAt,
      revokedAt: null,
      failureReason: null,
    },
  });
  await tx.auditLog.create({
    data: {
      actorId: input.actor.id,
      actorName: input.actor.fullName,
      action: input.auditAction,
      targetType: 'BiometricTemplate',
      targetId: input.cadetId,
      details: JSON.stringify({
        consentId: consent.id,
        sampleCount: 5,
        providerId: input.providerId,
        modelName: input.modelName,
        modelVersion: input.modelVersion,
        descriptorFormat: input.descriptorFormat,
        rawFramesPersisted: false,
      }),
    },
  });
}

/** Backward-compatible persistence entry point retained for FaceAPI test fixtures only. */
export async function persistFaceApiEnrollmentInTransaction(
  tx: Prisma.TransactionClient,
  input: PersistFaceApiEnrollmentInput,
): Promise<void> {
  return persistServerEnrollmentInTransaction(tx, {
    ...input,
    providerId: FACE_API_PROVIDER_ID,
    modelName: FACE_API_MODEL_NAME,
    modelVersion: FACE_API_MODEL_VERSION,
    descriptorFormat: BIOMETRIC_DESCRIPTOR_FORMAT,
  });
}

/** Persist the restored local SFace 1:N provider metadata and ciphertext. */
export async function persistSFaceEnrollmentInTransaction(
  tx: Prisma.TransactionClient,
  input: Omit<PersistServerEnrollmentInput, 'providerId' | 'modelName' | 'modelVersion' | 'descriptorFormat'>,
): Promise<void> {
  return persistServerEnrollmentInTransaction(tx, {
    ...input,
    providerId: SFACE_PROVIDER_ID,
    modelName: SFACE_MODEL_NAME,
    modelVersion: SFACE_MODEL_VERSION,
    descriptorFormat: SFACE_DESCRIPTOR_FORMAT,
  });
}
