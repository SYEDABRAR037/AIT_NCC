export interface ApplicationReviewEvent {
  stage: string;
  action: string;
  createdAt?: Date | string;
}

const REVIEW_COMPLETION_ACTIONS = new Set(['FORWARD', 'APPROVE', 'REJECT']);
const CYCLE_RESET_ACTIONS = new Set(['RETURN', 'HOLD', 'CORRECTION_REQUESTED']);
const INITIAL_REVIEW_STATUSES = new Set(['UNDER_REVIEW', 'HOLD', 'RETURNED']);
const SENIOR_REVIEW_STAGES = new Set(['SENIOR_REVIEW', 'SENIOR_FORWARDED']);
const PLATOON_SENIOR_REVIEW_STAGES = new Set(['PLATOON_SENIOR_REVIEW', 'PLATOON_SENIOR_FORWARDED']);

/** Reviews after the most recent return/hold belong to the current review cycle. */
export function currentReviewCycle(events: readonly ApplicationReviewEvent[]): ApplicationReviewEvent[] {
  const chronological = [...events].sort((a, b) =>
    new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
  let latestResetIndex = -1;
  chronological.forEach((event, index) => {
    if (CYCLE_RESET_ACTIONS.has(event.action.toUpperCase())) latestResetIndex = index;
  });
  return chronological.slice(latestResetIndex + 1);
}

export function isApplicationReviewStageAvailable(
  role: string,
  status: string,
  events: readonly ApplicationReviewEvent[]
): boolean {
  const cycle = currentReviewCycle(events);
  const seniorCompleted = cycle.some((event) =>
    SENIOR_REVIEW_STAGES.has(event.stage) && REVIEW_COMPLETION_ACTIONS.has(event.action.toUpperCase())
  );
  const platoonSeniorCompleted = cycle.some((event) =>
    PLATOON_SENIOR_REVIEW_STAGES.has(event.stage) && REVIEW_COMPLETION_ACTIONS.has(event.action.toUpperCase())
  );

  if (role === 'ADMIN_ANO') {
    return status === 'ANO_REVIEW' && seniorCompleted && platoonSeniorCompleted;
  }
  if (!INITIAL_REVIEW_STATUSES.has(status)) return false;
  if (role === 'SENIOR') return !seniorCompleted;
  if (role === 'PLATOON_SENIOR') return seniorCompleted && !platoonSeniorCompleted;
  return false;
}
