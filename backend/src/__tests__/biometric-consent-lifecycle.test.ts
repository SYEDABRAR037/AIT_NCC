import assert from 'assert';
import {
  assertNoStaffBooleanConsentBypass,
  assertTemplateEligibleForVerification,
  BiometricConsentGrant,
  BiometricEnrollmentAuthorizationRecord,
  BiometricPolicyError,
  BiometricTemplatePolicyRecord,
  computePolicyTextHash,
  isOrdinaryWorkflowBlockedByBiometricWithdrawal,
  validateAndConsumeEnrollmentAuthorization,
  validateSubjectConsentGrantInput,
} from '../services/biometricConsentPolicy.service';

const POLICY_TEXT = 'AIT NCC Biometric Attendance Consent v1.0 (Synthetic Test Text)';
const POLICY_HASH = computePolicyTextHash(POLICY_TEXT);

const expectPolicyError = (fn: () => unknown, expectedCode: string): void => {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof BiometricPolicyError, `Expected BiometricPolicyError(${expectedCode}), got ${String(caught)}`);
  assert.strictEqual(caught.code, expectedCode);
};

// 1. Staff boolean consent / replaceExisting bypass must be rejected
expectPolicyError(() => assertNoStaffBooleanConsentBypass({ biometricConsent: true }), 'BIOMETRIC_STAFF_BOOLEAN_CONSENT_FORBIDDEN');
expectPolicyError(() => assertNoStaffBooleanConsentBypass({ replaceExisting: true }), 'BIOMETRIC_STAFF_BOOLEAN_CONSENT_FORBIDDEN');
assertNoStaffBooleanConsentBypass({ descriptor: [] });

// 2. Guardian consent disabled & staff cannot grant consent on behalf of cadet
expectPolicyError(
  () =>
    validateSubjectConsentGrantInput({
      authenticatedUserId: 'cadet-1',
      targetSubjectCadetId: 'cadet-1',
      providerType: 'GUARDIAN',
      purpose: 'ATTENDANCE_1_TO_1',
      policyVersion: 'v1.0',
      policyTextHash: POLICY_HASH,
      expectedPolicyHash: POLICY_HASH,
    }),
  'BIOMETRIC_GUARDIAN_CONSENT_DISABLED',
);

expectPolicyError(
  () =>
    validateSubjectConsentGrantInput({
      authenticatedUserId: 'staff-ano-1',
      targetSubjectCadetId: 'cadet-1',
      providerType: 'SUBJECT',
      purpose: 'ATTENDANCE_1_TO_1',
      policyVersion: 'v1.0',
      policyTextHash: POLICY_HASH,
      expectedPolicyHash: POLICY_HASH,
    }),
  'BIOMETRIC_SUBJECT_MISMATCH',
);

expectPolicyError(
  () =>
    validateSubjectConsentGrantInput({
      authenticatedUserId: 'cadet-1',
      targetSubjectCadetId: 'cadet-1',
      providerType: 'SUBJECT',
      purpose: 'ATTENDANCE_1_TO_1',
      policyVersion: 'v1.0',
      policyTextHash: 'tampered-hash',
      expectedPolicyHash: POLICY_HASH,
    }),
  'BIOMETRIC_POLICY_HASH_MISMATCH',
);

// Valid subject consent input passes
validateSubjectConsentGrantInput({
  authenticatedUserId: 'cadet-1',
  targetSubjectCadetId: 'cadet-1',
  providerType: 'SUBJECT',
  purpose: 'ATTENDANCE_1_TO_1',
  policyVersion: 'v1.0',
  policyTextHash: POLICY_HASH,
  expectedPolicyHash: POLICY_HASH,
});

// 3. Single-use, subject-bound enrollment authorization & replay prevention
const baseTime = new Date('2026-11-30T00:00:00.000Z');
const activeGrant: BiometricConsentGrant = {
  grantId: 'grant-1',
  subjectCadetId: 'cadet-1',
  purpose: 'ATTENDANCE_1_TO_1',
  providerType: 'SUBJECT',
  policyVersion: 'v1.0',
  policyTextHash: POLICY_HASH,
  consentedAt: new Date(baseTime.getTime() - 60_000),
};

const authRecord: BiometricEnrollmentAuthorizationRecord = {
  authorizationId: 'auth-1',
  grantId: 'grant-1',
  subjectCadetId: 'cadet-1',
  purpose: 'ATTENDANCE_1_TO_1',
  kind: 'INITIAL_ENROLLMENT',
  authorizedByUserId: 'staff-ps-1',
  expiresAt: new Date(baseTime.getTime() + 60_000),
};

const consumed = validateAndConsumeEnrollmentAuthorization({
  authorization: authRecord,
  grant: activeGrant,
  now: baseTime,
});
assert(consumed.consumedAt instanceof Date);

// Replay of consumed authorization fails
expectPolicyError(
  () =>
    validateAndConsumeEnrollmentAuthorization({
      authorization: consumed,
      grant: activeGrant,
      now: baseTime,
    }),
  'BIOMETRIC_AUTHORIZATION_ALREADY_CONSUMED',
);

// Cross-cadet binding mismatch fails
expectPolicyError(
  () =>
    validateAndConsumeEnrollmentAuthorization({
      authorization: { ...authRecord, subjectCadetId: 'cadet-2' },
      grant: activeGrant,
      now: baseTime,
    }),
  'BIOMETRIC_AUTHORIZATION_BINDING_MISMATCH',
);

// 4. Re-enrollment requires a fresh grant after prior revocation
const revokedGrant: BiometricConsentGrant = {
  ...activeGrant,
  revokedAt: new Date(baseTime.getTime() - 10_000),
  revokedByUserId: 'cadet-1',
};

expectPolicyError(
  () =>
    validateAndConsumeEnrollmentAuthorization({
      authorization: { ...authRecord, kind: 'RE_ENROLLMENT' },
      grant: revokedGrant,
      priorRevokedGrant: revokedGrant,
      now: baseTime,
    }),
  'BIOMETRIC_CONSENT_REVOKED',
);

const freshGrant: BiometricConsentGrant = {
  grantId: 'grant-2',
  subjectCadetId: 'cadet-1',
  purpose: 'ATTENDANCE_1_TO_1',
  providerType: 'SUBJECT',
  policyVersion: 'v1.0',
  policyTextHash: POLICY_HASH,
  consentedAt: new Date(baseTime.getTime() - 5_000),
};

const reEnrollConsumed = validateAndConsumeEnrollmentAuthorization({
  authorization: { ...authRecord, authorizationId: 'auth-2', grantId: 'grant-2', kind: 'RE_ENROLLMENT' },
  grant: freshGrant,
  priorRevokedGrant: revokedGrant,
  now: baseTime,
});
assert(reEnrollConsumed.consumedAt instanceof Date);

// 5. Template verification fails closed when provider not cleared, quarantined, null-linked, or revoked
const activeTemplate: BiometricTemplatePolicyRecord = {
  templateId: 'tpl-1',
  cadetId: 'cadet-1',
  lifecycleState: 'ACTIVE',
  consentGrantId: 'grant-1',
};

expectPolicyError(
  () => assertTemplateEligibleForVerification({ template: activeTemplate, grant: activeGrant, providerCleared: false }),
  'BIOMETRIC_PROVIDER_NOT_CLEARED',
);

expectPolicyError(
  () =>
    assertTemplateEligibleForVerification({
      template: { ...activeTemplate, lifecycleState: 'QUARANTINED' },
      grant: activeGrant,
      providerCleared: true,
    }),
  'BIOMETRIC_TEMPLATE_NOT_ACTIVE',
);

expectPolicyError(
  () =>
    assertTemplateEligibleForVerification({
      template: { ...activeTemplate, consentGrantId: null },
      grant: activeGrant,
      providerCleared: true,
    }),
  'BIOMETRIC_CONSENT_LINK_MISSING',
);

expectPolicyError(
  () =>
    assertTemplateEligibleForVerification({
      template: activeTemplate,
      grant: revokedGrant,
      providerCleared: true,
    }),
  'BIOMETRIC_CONSENT_REVOKED',
);

assertTemplateEligibleForVerification({ template: activeTemplate, grant: activeGrant, providerCleared: true });

// 6. Ordinary workflows unaffected by withdrawal
assert.strictEqual(isOrdinaryWorkflowBlockedByBiometricWithdrawal(), false);

console.log('PASS: all BSR-03 biometric consent lifecycle and fail-closed policy tests passed.');
