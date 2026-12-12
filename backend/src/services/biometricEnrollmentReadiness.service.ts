import { Prisma } from '@prisma/client';
import { decryptBiometricPayload, isBiometricPayloadCompatible, BiometricKeyring } from './biometricCrypto.service';
import { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_VERSION } from './biometricConsentPolicy.service';
import { isSFacePayloadCompatible, SFACE_MODEL_NAME, SFACE_MODEL_VERSION, SFACE_PROVIDER_ID } from './sfaceRecognition.service';

export type SFaceEnrollmentStatus = 'ENROLLED' | 'NOT_ENROLLED' | 'CONSENT_REQUIRED' | 'CONSENT_REVOKED' | 'ENROLLMENT_UNAVAILABLE' | 'PROVIDER_NOT_CLEARED';

export function buildSFaceReadinessCadetWhere(authorizedCadetIds: string[] | null): Prisma.UserWhereInput {
  return {
    role: 'CADET',
    status: { in: ['APPROVED', 'ACTIVE'] },
    ...(authorizedCadetIds === null ? {} : { id: { in: authorizedCadetIds } }),
  };
}

/** Classifies only the authoritative encrypted BiometricEnrollment record and its linked 1:N subject consent. */
export function evaluateSFaceEnrollmentStatus(params: {
  cadetId: string;
  enrollment: any | null;
  latestConsent: any | null;
  keyring: BiometricKeyring | null;
  providerCleared: boolean;
}): SFaceEnrollmentStatus {
  const { cadetId, enrollment, latestConsent, keyring, providerCleared } = params;
  if (latestConsent?.purpose !== 'ATTENDANCE_1_TO_N' || latestConsent?.providerType !== 'SUBJECT') return 'CONSENT_REQUIRED';
  if (latestConsent.revokedAt) return 'CONSENT_REVOKED';
  if (latestConsent.policyVersion !== BIOMETRIC_1_TO_N_POLICY_VERSION
    || latestConsent.policyTextHash !== BIOMETRIC_1_TO_N_POLICY_HASH) return 'CONSENT_REQUIRED';
  if (!enrollment || enrollment.status !== 'ENROLLED' || enrollment.revokedAt) return 'NOT_ENROLLED';
  if (enrollment.cadetId !== cadetId || enrollment.providerId !== SFACE_PROVIDER_ID
    || enrollment.consentGrantId !== latestConsent.id || !enrollment.enrolledAt
    || enrollment.enrolledAt < latestConsent.consentedAt
    || !enrollment.encryptedTemplate || !keyring) return 'ENROLLMENT_UNAVAILABLE';

  let descriptor: number[] | undefined;
  try {
    const payload = decryptBiometricPayload(enrollment.encryptedTemplate, cadetId, keyring);
    descriptor = payload.descriptor;
    const valid = isBiometricPayloadCompatible(payload, { modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION })
      && isSFacePayloadCompatible(payload)
      && payload.consent.subjectId === cadetId
      && payload.consent.recordedById === cadetId
      && payload.consent.recordedByRole === 'CADET'
      && payload.consent.purpose === 'ATTENDANCE_1_TO_N'
      && payload.consent.policyVersion === latestConsent.policyVersion
      && payload.consent.consentedAt === latestConsent.consentedAt.toISOString();
    if (!valid) return 'ENROLLMENT_UNAVAILABLE';
  } catch {
    return 'ENROLLMENT_UNAVAILABLE';
  } finally {
    descriptor?.fill(0);
  }
  return providerCleared ? 'ENROLLED' : 'PROVIDER_NOT_CLEARED';
}
