import { createHash } from 'crypto';

export type BiometricConsentProviderType = 'SUBJECT' | 'GUARDIAN';
export type BiometricConsentPurposeType = 'ATTENDANCE_1_TO_1' | 'ATTENDANCE_1_TO_N';
export type BiometricTemplateLifecycleState = 'QUARANTINED' | 'ACTIVE' | 'REVOKED' | 'DELETED';
export type BiometricAuthorizationKind = 'INITIAL_ENROLLMENT' | 'RE_ENROLLMENT';

export interface BiometricConsentGrant {
  grantId: string;
  subjectCadetId: string;
  purpose: BiometricConsentPurposeType;
  providerType: BiometricConsentProviderType;
  policyVersion: string;
  policyTextHash: string;
  consentedAt: Date;
  revokedAt?: Date | null;
  revokedByUserId?: string | null;
}

export interface BiometricEnrollmentAuthorizationRecord {
  authorizationId: string;
  grantId: string;
  subjectCadetId: string;
  purpose: BiometricConsentPurposeType;
  kind: BiometricAuthorizationKind;
  authorizedByUserId: string;
  expiresAt: Date;
  consumedAt?: Date | null;
}

export interface BiometricTemplatePolicyRecord {
  templateId: string;
  cadetId: string;
  lifecycleState: BiometricTemplateLifecycleState;
  consentGrantId: string | null;
}

export class BiometricPolicyError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 403) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.name = 'BiometricPolicyError';
  }
}

export const computePolicyTextHash = (canonicalPolicyText: string): string =>
  createHash('sha256').update(canonicalPolicyText.trim(), 'utf8').digest('hex');

export const BIOMETRIC_CONSENT_POLICY_VERSION = '2026.12.v1';
export const BIOMETRIC_CONSENT_POLICY_TEXT =
  'AIT NCC Optional Biometric Attendance Notice (v2026.12.v1): Facial verification is strictly optional for 1:1 attendance verification during authorized NCC parades and training sessions. Unencrypted raw facial photos are not retained for recognition; protected biometric templates are used solely after approved provider clearance and institutional authorization. You may withdraw consent and delete any stored enrollment at any time without affecting registration, login, or manual attendance.';
export const BIOMETRIC_CONSENT_POLICY_HASH = computePolicyTextHash(BIOMETRIC_CONSENT_POLICY_TEXT);
export const BIOMETRIC_1_TO_N_POLICY_VERSION = '2026.12.v2';
export const BIOMETRIC_1_TO_N_POLICY_TEXT =
  'AIT NCC Optional Automatic Roster Identification Notice (v2026.12.v2): If enabled after model, privacy, and technical clearance, one live camera capture during an authorized NCC attendance session may be compared server-side against encrypted face templates of opted-in cadets eligible for that session, to identify the cadet and record attendance. This is roster identification (1:N), not one-to-one verification. Staff cannot grant consent for you. Enrollment creates a protected face template from five temporary JPEG captures; raw captures are not retained. The retention period, responsible data controller/contact, publication date, and deletion completion timeline have not yet been approved or published. Therefore roster identification and enrollment are not currently available. Participation is optional; manual attendance remains available. You may withdraw consent; withdrawal blocks future biometric matching and revokes the associated enrollment.';
export const BIOMETRIC_1_TO_N_POLICY_HASH = computePolicyTextHash(BIOMETRIC_1_TO_N_POLICY_TEXT);
export const BIOMETRIC_1_TO_N_POLICY_PUBLISHED = false;

/**
 * Rejects legacy staff-submitted boolean consent or replaceExisting flags.
 * Subject consent must come from an explicit subject-bound grant record.
 */
export const assertNoStaffBooleanConsentBypass = (body: Record<string, unknown>): void => {
  if (body.biometricConsent !== undefined || body.replaceExisting !== undefined) {
    throw new BiometricPolicyError(
      'BIOMETRIC_STAFF_BOOLEAN_CONSENT_FORBIDDEN',
      'Staff-submitted biometricConsent/replaceExisting flags are not valid consent evidence.',
      400,
    );
  }
};

/**
 * Validates creation of a new subject-only informed consent grant (BSR-03).
 * Guardian consent remains disabled until institutional decision I-03 is approved.
 */
export const validateSubjectConsentGrantInput = (params: {
  authenticatedUserId: string;
  targetSubjectCadetId: string;
  providerType: BiometricConsentProviderType;
  purpose: BiometricConsentPurposeType;
  policyVersion: string;
  policyTextHash: string;
  expectedPolicyHash: string;
  existingActiveGrant?: BiometricConsentGrant | null;
}): void => {
  if (params.providerType === 'GUARDIAN') {
    throw new BiometricPolicyError(
      'BIOMETRIC_GUARDIAN_CONSENT_DISABLED',
      'Guardian biometric consent is disabled pending institutional policy approval.',
      403,
    );
  }

  if (params.authenticatedUserId !== params.targetSubjectCadetId) {
    throw new BiometricPolicyError(
      'BIOMETRIC_SUBJECT_MISMATCH',
      'Staff or third-party users cannot grant biometric consent on behalf of a cadet.',
      403,
    );
  }

  if (!params.policyVersion.trim() || params.policyTextHash !== params.expectedPolicyHash) {
    throw new BiometricPolicyError(
      'BIOMETRIC_POLICY_HASH_MISMATCH',
      'Consent must reference the exact published policy version and canonical text hash.',
      400,
    );
  }

  if (params.existingActiveGrant && !params.existingActiveGrant.revokedAt) {
    throw new BiometricPolicyError(
      'BIOMETRIC_ACTIVE_GRANT_ALREADY_EXISTS',
      'An active biometric consent grant already exists for this purpose.',
      409,
    );
  }
};

/**
 * Atomically validates and consumes a single-use enrollment or re-enrollment authorization.
 */
export const validateAndConsumeEnrollmentAuthorization = (params: {
  authorization: BiometricEnrollmentAuthorizationRecord;
  grant: BiometricConsentGrant;
  existingTemplate?: BiometricTemplatePolicyRecord | null;
  priorRevokedGrant?: BiometricConsentGrant | null;
  now?: Date;
}): BiometricEnrollmentAuthorizationRecord => {
  const now = params.now ?? new Date();
  const { authorization, grant, existingTemplate, priorRevokedGrant } = params;

  if (authorization.consumedAt) {
    throw new BiometricPolicyError(
      'BIOMETRIC_AUTHORIZATION_ALREADY_CONSUMED',
      'Enrollment authorization has already been used.',
      409,
    );
  }

  if (authorization.expiresAt.getTime() <= now.getTime()) {
    throw new BiometricPolicyError(
      'BIOMETRIC_AUTHORIZATION_EXPIRED',
      'Enrollment authorization has expired.',
      400,
    );
  }

  if (
    authorization.subjectCadetId !== grant.subjectCadetId
    || authorization.grantId !== grant.grantId
    || authorization.purpose !== grant.purpose
  ) {
    throw new BiometricPolicyError(
      'BIOMETRIC_AUTHORIZATION_BINDING_MISMATCH',
      'Enrollment authorization does not match the subject consent grant.',
      403,
    );
  }

  if (grant.revokedAt) {
    throw new BiometricPolicyError(
      'BIOMETRIC_CONSENT_REVOKED',
      'Cannot enroll using a revoked consent grant.',
      403,
    );
  }

  if (authorization.kind === 'INITIAL_ENROLLMENT' && existingTemplate && existingTemplate.lifecycleState === 'ACTIVE') {
    throw new BiometricPolicyError(
      'BIOMETRIC_TEMPLATE_ALREADY_ACTIVE',
      'Active template already exists; re-enrollment requires revocation and fresh consent.',
      409,
    );
  }

  if (authorization.kind === 'RE_ENROLLMENT') {
    if (!priorRevokedGrant?.revokedAt || grant.grantId === priorRevokedGrant.grantId) {
      throw new BiometricPolicyError(
        'BIOMETRIC_FRESH_CONSENT_REQUIRED',
        'Re-enrollment requires a new consent grant issued after prior revocation.',
        403,
      );
    }
    if (grant.consentedAt.getTime() < priorRevokedGrant.revokedAt.getTime()) {
      throw new BiometricPolicyError(
        'BIOMETRIC_FRESH_CONSENT_REQUIRED',
        'Consent grant predates the prior revocation and cannot authorize re-enrollment.',
        403,
      );
    }
  }

  return {
    ...authorization,
    consumedAt: now,
  };
};

/**
 * Fail-closed check executed before any template decryption or biometric comparison.
 */
export const assertTemplateEligibleForVerification = (params: {
  template: BiometricTemplatePolicyRecord;
  grant?: BiometricConsentGrant | null;
  providerCleared: boolean;
}): void => {
  if (!params.providerCleared) {
    throw new BiometricPolicyError(
      'BIOMETRIC_PROVIDER_NOT_CLEARED',
      'Biometric verification is unavailable. Use the authorized manual attendance workflow.',
      503,
    );
  }

  const { template, grant } = params;
  if (template.lifecycleState !== 'ACTIVE') {
    throw new BiometricPolicyError(
      'BIOMETRIC_TEMPLATE_NOT_ACTIVE',
      `Template lifecycle state ${template.lifecycleState} is not eligible for verification.`,
      403,
    );
  }

  if (!template.consentGrantId || !grant || grant.grantId !== template.consentGrantId) {
    throw new BiometricPolicyError(
      'BIOMETRIC_CONSENT_LINK_MISSING',
      'Template lacks a matching active consent grant.',
      403,
    );
  }

  if (grant.subjectCadetId !== template.cadetId || grant.revokedAt) {
    throw new BiometricPolicyError(
      'BIOMETRIC_CONSENT_REVOKED',
      'Biometric consent is missing, mismatched, or revoked.',
      403,
    );
  }
};

/**
 * Withdrawal of biometric consent must never block ordinary authentication,
 * registration, or manual attendance workflows.
 */
export const isOrdinaryWorkflowBlockedByBiometricWithdrawal = (): boolean => false;
