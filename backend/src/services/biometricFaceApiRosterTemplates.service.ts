import { createHash } from 'crypto';
import {
  BIOMETRIC_DESCRIPTOR_FORMAT,
  BiometricKeyring,
  decryptBiometricPayload,
  isBiometricPayloadCompatible,
} from './biometricCrypto.service';
import { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_VERSION } from './biometricConsentPolicy.service';
import { FACE_API_MODEL_NAME, FACE_API_MODEL_VERSION, FACE_API_PROVIDER_ID, FaceApiRosterTemplate } from './legacyFaceApiMetadata.service';

export interface ValidFaceApiRosterEnrollment {
  id: string;
  cadetId: string;
  consentGrantId: string;
  encryptedTemplate: string;
}

export interface FaceApiRosterTemplateResult {
  candidateEnrollmentCount: number;
  enrollments: ValidFaceApiRosterEnrollment[];
  templates: FaceApiRosterTemplate[];
  bindingByCadet: Map<string, { enrollmentId: string; consentGrantId: string; encryptedTemplateSha256: string }>;
}

/**
 * Retrieve and validate only records for server-derived eligible cadet IDs.
 * The returned plaintext descriptors are ephemeral and callers must zero them
 * after matching. This helper does not decide authorization or call inference.
 */
export async function loadFaceApiRosterTemplates(
  db: any,
  eligibleCadetIds: string[],
  keyring: BiometricKeyring,
): Promise<FaceApiRosterTemplateResult> {
  if (!Array.isArray(eligibleCadetIds) || eligibleCadetIds.length === 0 || eligibleCadetIds.length > 1000) {
    return { candidateEnrollmentCount: 0, enrollments: [], templates: [], bindingByCadet: new Map() };
  }

  const activeCadets = await db.user.findMany({
    where: { id: { in: eligibleCadetIds }, role: 'CADET', status: 'ACTIVE' },
    select: { id: true },
  });
  const activeIds = activeCadets.map((cadet: { id: string }) => cadet.id);
  const candidates = activeIds.length ? await db.biometricEnrollment.findMany({
    where: {
      cadetId: { in: activeIds },
      status: 'ENROLLED',
      revokedAt: null,
      providerId: FACE_API_PROVIDER_ID,
      consent: { is: { purpose: 'ATTENDANCE_1_TO_N', providerType: 'SUBJECT', revokedAt: null } },
    },
    select: {
      id: true,
      cadetId: true,
      consentGrantId: true,
      encryptedTemplate: true,
      providerId: true,
      consent: { select: {
        id: true,
        subjectCadetId: true,
        purpose: true,
        providerType: true,
        policyVersion: true,
        policyTextHash: true,
        consentedAt: true,
        revokedAt: true,
      } },
    },
  }) : [];

  const enrollments: ValidFaceApiRosterEnrollment[] = [];
  const templates: FaceApiRosterTemplate[] = [];
  const bindingByCadet = new Map<string, { enrollmentId: string; consentGrantId: string; encryptedTemplateSha256: string }>();
  for (const enrollment of candidates) {
    const consent = enrollment.consent;
    if (enrollment.providerId !== FACE_API_PROVIDER_ID || !enrollment.consentGrantId
      || !enrollment.encryptedTemplate || !consent
      || consent.id !== enrollment.consentGrantId || consent.subjectCadetId !== enrollment.cadetId
      || consent.purpose !== 'ATTENDANCE_1_TO_N' || consent.providerType !== 'SUBJECT' || consent.revokedAt
      || consent.policyVersion !== BIOMETRIC_1_TO_N_POLICY_VERSION
      || consent.policyTextHash !== BIOMETRIC_1_TO_N_POLICY_HASH) continue;

    let payload;
    try { payload = decryptBiometricPayload(enrollment.encryptedTemplate, enrollment.cadetId, keyring); }
    catch { continue; }
    const compatible = isBiometricPayloadCompatible(payload, { modelName: FACE_API_MODEL_NAME, modelVersion: FACE_API_MODEL_VERSION })
      && payload.captureStatus === 'SERVER_VERIFIED'
      && payload.descriptorFormat === BIOMETRIC_DESCRIPTOR_FORMAT
      && payload.consent.subjectId === enrollment.cadetId
      && payload.consent.purpose === 'ATTENDANCE_1_TO_N'
      && payload.consent.policyVersion === consent.policyVersion
      && payload.consent.consentedAt === consent.consentedAt.toISOString()
      && payload.descriptor.length === 128
      && payload.descriptor.every(Number.isFinite);
    if (!compatible) {
      payload.descriptor.fill(0);
      continue;
    }

    enrollments.push({ id: enrollment.id, cadetId: enrollment.cadetId, consentGrantId: enrollment.consentGrantId, encryptedTemplate: enrollment.encryptedTemplate });
    templates.push({ cadetId: enrollment.cadetId, descriptor: payload.descriptor });
    bindingByCadet.set(enrollment.cadetId, {
      enrollmentId: enrollment.id,
      consentGrantId: enrollment.consentGrantId,
      encryptedTemplateSha256: createHash('sha256').update(enrollment.encryptedTemplate, 'utf8').digest('hex'),
    });
  }

  return { candidateEnrollmentCount: candidates.length, enrollments, templates, bindingByCadet };
}
