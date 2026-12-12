import {
  BiometricKeyring,
  decryptBiometricPayload,
  isBiometricPayloadCompatible,
} from './biometricCrypto.service';
import { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_VERSION } from './biometricConsentPolicy.service';
import {
  encryptedTemplateFingerprint,
  isSFacePayloadCompatible,
  SFACE_MODEL_NAME,
  SFACE_MODEL_VERSION,
  SFACE_PROVIDER_ID,
  SFaceRosterTemplate,
} from './sfaceRecognition.service';

export interface ValidSFaceRosterEnrollment {
  id: string;
  cadetId: string;
  consentGrantId: string;
  encryptedTemplate: string;
  providerId: string;
}

export interface SFaceRosterTemplateResult {
  candidateEnrollmentCount: number;
  enrollments: ValidSFaceRosterEnrollment[];
  templates: SFaceRosterTemplate[];
  bindingByCadet: Map<string, {
    enrollmentId: string;
    consentGrantId: string;
    encryptedTemplateSha256: string;
    providerId: string;
    modelName: string;
    modelVersion: string;
    descriptorFormat: 'sface-float32-128-v1';
    policyVersion: string;
    policyTextHash: string;
  }>;
}

const emptyResult = (): SFaceRosterTemplateResult => ({
  candidateEnrollmentCount: 0, enrollments: [], templates: [], bindingByCadet: new Map(),
});

/**
 * Load only current, active, subject-consented SFace enrollments whose IDs
 * came from the server-derived attendance scope. FaceAPI and legacy records
 * are intentionally incompatible and are never converted here.
 */
export async function loadSFaceRosterTemplates(
  db: any,
  eligibleCadetIds: string[],
  keyring: BiometricKeyring,
): Promise<SFaceRosterTemplateResult> {
  if (!Array.isArray(eligibleCadetIds) || eligibleCadetIds.length === 0 || eligibleCadetIds.length > 1000) return emptyResult();

  const activeCadets = await db.user.findMany({
    // Match the canonical attendance eligibility status filter: a cadet must
    // be APPROVED or ACTIVE, then separately have an active enrollment.
    where: { id: { in: eligibleCadetIds }, role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
    select: { id: true },
  });
  const activeIds = activeCadets.map((cadet: { id: string }) => cadet.id);
  const candidates = activeIds.length ? await db.biometricEnrollment.findMany({
    where: {
      cadetId: { in: activeIds },
      status: 'ENROLLED',
      revokedAt: null,
      providerId: SFACE_PROVIDER_ID,
      consent: { is: {
        purpose: 'ATTENDANCE_1_TO_N',
        providerType: 'SUBJECT',
        revokedAt: null,
        policyVersion: BIOMETRIC_1_TO_N_POLICY_VERSION,
        policyTextHash: BIOMETRIC_1_TO_N_POLICY_HASH,
      } },
    },
    select: {
      id: true, cadetId: true, consentGrantId: true, encryptedTemplate: true, providerId: true,
      consent: { select: {
        id: true, subjectCadetId: true, purpose: true, providerType: true,
        policyVersion: true, policyTextHash: true, consentedAt: true, revokedAt: true,
      } },
    },
  }) : [];

  const enrollments: ValidSFaceRosterEnrollment[] = [];
  const templates: SFaceRosterTemplate[] = [];
  const bindingByCadet: SFaceRosterTemplateResult['bindingByCadet'] = new Map();
  for (const enrollment of candidates) {
    const consent = enrollment.consent;
    if (enrollment.providerId !== SFACE_PROVIDER_ID || !enrollment.consentGrantId
      || !enrollment.encryptedTemplate || !consent
      || consent.id !== enrollment.consentGrantId || consent.subjectCadetId !== enrollment.cadetId
      || consent.purpose !== 'ATTENDANCE_1_TO_N' || consent.providerType !== 'SUBJECT' || consent.revokedAt
      || consent.policyVersion !== BIOMETRIC_1_TO_N_POLICY_VERSION
      || consent.policyTextHash !== BIOMETRIC_1_TO_N_POLICY_HASH) continue;

    let payload;
    try { payload = decryptBiometricPayload(enrollment.encryptedTemplate, enrollment.cadetId, keyring); }
    catch { continue; }
    const compatible = isBiometricPayloadCompatible(payload, { modelName: SFACE_MODEL_NAME, modelVersion: SFACE_MODEL_VERSION })
      && isSFacePayloadCompatible(payload)
      && payload.consent.subjectId === enrollment.cadetId
      && payload.consent.purpose === 'ATTENDANCE_1_TO_N'
      && payload.consent.policyVersion === consent.policyVersion
      && payload.consent.consentedAt === consent.consentedAt.toISOString();
    if (!compatible) {
      payload.descriptor.fill(0);
      continue;
    }

    enrollments.push({
      id: enrollment.id, cadetId: enrollment.cadetId,
      consentGrantId: enrollment.consentGrantId, encryptedTemplate: enrollment.encryptedTemplate,
      providerId: enrollment.providerId,
    });
    templates.push({ cadetId: enrollment.cadetId, descriptor: payload.descriptor });
    bindingByCadet.set(enrollment.cadetId, {
      enrollmentId: enrollment.id,
      consentGrantId: enrollment.consentGrantId,
      encryptedTemplateSha256: encryptedTemplateFingerprint(enrollment.encryptedTemplate),
      providerId: SFACE_PROVIDER_ID,
      modelName: SFACE_MODEL_NAME,
      modelVersion: SFACE_MODEL_VERSION,
      descriptorFormat: 'sface-float32-128-v1',
      policyVersion: consent.policyVersion,
      policyTextHash: consent.policyTextHash,
    });
  }
  return { candidateEnrollmentCount: candidates.length, enrollments, templates, bindingByCadet };
}
