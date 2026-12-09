export interface ReviewerScopeTarget {
  role: string;
  cadetId: string;
  seniorAssignments: string[];
  cadetPlatoon: string | null;
  authorizedPlatoons: string[];
}

export interface PendingApplicationScopeInput {
  role: string;
  seniorAssignments?: string[];
  seniorPlatoon?: string | null;
  assignedPlatoons?: string[];
}

/** Build the database filter used by each initial reviewer and by final ANO review. */
export function buildPendingApplicationsWhere({
  role,
  seniorAssignments = [],
  seniorPlatoon,
  assignedPlatoons = [],
}: PendingApplicationScopeInput): Record<string, unknown> {
  const where: Record<string, unknown> = {
    role: 'CADET',
    status: role === 'ADMIN_ANO' ? 'ANO_REVIEW' : { in: ['UNDER_REVIEW', 'HOLD', 'RETURNED'] },
  };

  if (role === 'SENIOR') {
    const scope = [
      ...(seniorAssignments.length ? [{ id: { in: seniorAssignments } }] : []),
      ...(seniorPlatoon ? [{ requestedPlatoonName: seniorPlatoon }] : []),
    ];
    where.OR = scope.length ? scope : [{ id: { in: [] } }];
  } else if (role === 'PLATOON_SENIOR') {
    where.OR = assignedPlatoons.length ? [
      { requestedPlatoonName: { in: assignedPlatoons } },
      { requestedPlatoonName: null, platoonName: { in: assignedPlatoons } },
    ] : [{ id: { in: [] } }];
  }

  return where;
}

export const reviewerCanAccessCadet = ({
  role,
  cadetId,
  seniorAssignments,
  cadetPlatoon,
  authorizedPlatoons,
}: ReviewerScopeTarget): boolean => {
  if (role === 'ADMIN_ANO') return true;
  if (role === 'SENIOR') {
    return seniorAssignments.includes(cadetId) || Boolean(cadetPlatoon && authorizedPlatoons.includes(cadetPlatoon));
  }
  if (role === 'PLATOON_SENIOR') return Boolean(cadetPlatoon && authorizedPlatoons.includes(cadetPlatoon));
  return false;
};
