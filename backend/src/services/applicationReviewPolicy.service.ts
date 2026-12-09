import { AccountStatus } from '@prisma/client';

/** Initial reviewers recommend; only ANO/Admin makes the final decision. */
export function nextApplicationStatus(role: string, action: string): AccountStatus | null {
  if (role === 'ADMIN_ANO') {
    if (action === 'APPROVE') return 'ACTIVE';
    if (action === 'REJECT') return 'REJECTED';
    if (action === 'HOLD' || action === 'RETURN' || action === 'CORRECTION_REQUESTED') return 'RETURNED';
    return null;
  }

  if (role !== 'SENIOR' && role !== 'PLATOON_SENIOR') return null;
  // APPROVE remains a compatibility alias for older clients, but initial
  // reviewers can only recommend/forward; final decisions belong to Admin/ANO.
  if (action === 'APPROVE' || action === 'FORWARD') return 'ANO_REVIEW';
  return null;
}
