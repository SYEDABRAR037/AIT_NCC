export type LocalGalleryBlockReason =
  | 'NO_ACTIVE_ENROLLMENT'
  | 'CONSENT_REQUIRED'
  | 'TEMPLATE_MISSING'
  | 'ENCRYPTION_KEY_UNAVAILABLE'
  | 'TEMPLATE_FORMAT_UNSUPPORTED'
  | 'TEMPLATE_INTEGRITY_FAILED';

/** Classify only metadata needed to explain why an in-scope cadet is not in a local gallery. */
export function localGalleryBlockReason(input: {
  enrollmentStatus?: string | null;
  enrollmentRevoked?: boolean;
  consentPurpose?: string | null;
  consentRevoked?: boolean;
  templateExists?: boolean;
  templateCheck?: 'OK' | 'KEY_UNAVAILABLE' | 'INTEGRITY_FAILED' | 'FORMAT_UNSUPPORTED';
}): LocalGalleryBlockReason | null {
  if (input.enrollmentStatus !== 'ENROLLED' || input.enrollmentRevoked) return 'NO_ACTIVE_ENROLLMENT';
  if (input.consentPurpose !== 'ATTENDANCE_1_TO_1' || input.consentRevoked) return 'CONSENT_REQUIRED';
  if (!input.templateExists) return 'TEMPLATE_MISSING';
  if (input.templateCheck === 'KEY_UNAVAILABLE') return 'ENCRYPTION_KEY_UNAVAILABLE';
  if (input.templateCheck === 'FORMAT_UNSUPPORTED') return 'TEMPLATE_FORMAT_UNSUPPORTED';
  if (input.templateCheck === 'INTEGRITY_FAILED') return 'TEMPLATE_INTEGRITY_FAILED';
  return null;
}

export function localGalleryBlockMessage(reason: LocalGalleryBlockReason): string {
  const messages: Record<LocalGalleryBlockReason, string> = {
    NO_ACTIVE_ENROLLMENT: 'has no active face enrollment',
    CONSENT_REQUIRED: 'has not granted active face-attendance consent',
    TEMPLATE_MISSING: 'has no saved face template',
    ENCRYPTION_KEY_UNAVAILABLE: 'has a saved face template that this local backend key cannot unlock',
    TEMPLATE_FORMAT_UNSUPPORTED: 'has a saved face template in an unsupported format',
    TEMPLATE_INTEGRITY_FAILED: 'has a saved face template that failed its integrity check',
  };
  return messages[reason];
}
