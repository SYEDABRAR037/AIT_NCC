import { AccountStatus } from '@prisma/client';

/** Senior and Platoon Senior act in order; only ANO/Admin makes the final decision. */
export function nextApplicationStatus(role: string, action: string): AccountStatus | null {
  if (role === 'ADMIN_ANO') {
    if (action === 'APPROVE') return 'ACTIVE';
    if (action === 'REJECT') return 'REJECTED';
    if (action === 'HOLD' || action === 'RETURN' || action === 'CORRECTION_REQUESTED') return 'RETURNED';
    return null;
  }

  if (role !== 'SENIOR' && role !== 'PLATOON_SENIOR') return null;
  // Initial reviewers may endorse/forward or return the dossier for correction.
  // Rejection remains a final decision and belongs to Admin/ANO.
  if (action === 'APPROVE' || action === 'FORWARD') {
    return role === 'SENIOR' ? 'UNDER_REVIEW' : 'ANO_REVIEW';
  }
  if (action === 'HOLD' || action === 'RETURN' || action === 'CORRECTION_REQUESTED') return 'RETURNED';
  return null;
}
