import { AccountStatus } from '@prisma/client';

/** Initial reviewers recommend; only ANO/Admin makes the final approval/rejection decision. */
export function nextApplicationStatus(role: string, action: string): AccountStatus | null {
  if (role === 'ADMIN_ANO') {
    if (action === 'APPROVE') return 'ACTIVE';
    if (action === 'REJECT') return 'REJECTED';
    if (action === 'HOLD' || action === 'RETURN' || action === 'CORRECTION_REQUESTED') return 'RETURNED';
    return null;
  }

  if (role !== 'SENIOR' && role !== 'PLATOON_SENIOR') return null;
  if (action === 'APPROVE' || action === 'FORWARD' || action === 'REJECT') return 'ANO_REVIEW';
  if (action === 'HOLD' || action === 'RETURN' || action === 'CORRECTION_REQUESTED') return 'RETURNED';
  return null;
}
