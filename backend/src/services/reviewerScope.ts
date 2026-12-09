export const INITIAL_REVIEW_STATUSES = ['UNDER_REVIEW', 'HOLD', 'RETURNED'] as const;

export interface ReviewerScopeTarget {
  role: string;
  status: string;
}

export interface PendingApplicationScopeInput {
  role: string;
}

/** Both initial reviewer roles share every pending cadet application. */
export function buildPendingApplicationsWhere({ role }: PendingApplicationScopeInput): Record<string, unknown> {
  if (role === 'SENIOR' || role === 'PLATOON_SENIOR') {
    return {
      role: 'CADET',
      status: { in: [...INITIAL_REVIEW_STATUSES] },
    };
  }

  if (role === 'ADMIN_ANO') {
    return { role: 'CADET', status: 'ANO_REVIEW' };
  }

  // Fail closed if a caller bypasses the route role guard.
  return { id: { in: [] } };
}

/** Details and review actions are authorized by workflow stage, never by platoon or assignment. */
export function reviewerCanAccessCadet({ role, status }: ReviewerScopeTarget): boolean {
  if (role === 'ADMIN_ANO') return status === 'ANO_REVIEW';
  if (role === 'SENIOR' || role === 'PLATOON_SENIOR') {
    return INITIAL_REVIEW_STATUSES.includes(status as (typeof INITIAL_REVIEW_STATUSES)[number]);
  }
  return false;
}
