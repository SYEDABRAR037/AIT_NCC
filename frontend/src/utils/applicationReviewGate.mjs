const REVIEW_COMPLETION_ACTIONS = new Set(['FORWARD', 'APPROVE', 'REJECT']);
const CYCLE_RESET_ACTIONS = new Set(['RETURN', 'HOLD', 'CORRECTION_REQUESTED']);
const SENIOR_REVIEW_STAGES = new Set(['SENIOR_REVIEW', 'SENIOR_FORWARDED']);
const PLATOON_SENIOR_REVIEW_STAGES = new Set(['PLATOON_SENIOR_REVIEW', 'PLATOON_SENIOR_FORWARDED']);

/** Mirrors backend currentReviewCycle(): only reviews after the latest return/hold count. */
export function currentApplicationReviewCycle(events = []) {
  const chronological = [...events].sort((a, b) =>
    new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
  let latestResetIndex = -1;
  chronological.forEach((event, index) => {
    if (CYCLE_RESET_ACTIONS.has(String(event.action || '').toUpperCase())) latestResetIndex = index;
  });
  return chronological.slice(latestResetIndex + 1);
}

/** Mirrors the backend ADMIN_ANO readiness rule without replacing server authorization. */
export function getAnoFinalApprovalGate(application) {
  const currentCycle = currentApplicationReviewCycle(application.applicationReviews || []);
  const seniorCompleted = currentCycle.some((event) =>
    SENIOR_REVIEW_STAGES.has(String(event.stage || ''))
      && REVIEW_COMPLETION_ACTIONS.has(String(event.action || '').toUpperCase())
  );
  const platoonSeniorCompleted = currentCycle.some((event) =>
    PLATOON_SENIOR_REVIEW_STAGES.has(String(event.stage || ''))
      && REVIEW_COMPLETION_ACTIONS.has(String(event.action || '').toUpperCase())
  );
  const status = String(application.status || '');
  const ready = status === 'ANO_REVIEW' && seniorCompleted && platoonSeniorCompleted;
  const pendingStage = !seniorCompleted
    ? 'Senior review'
    : !platoonSeniorCompleted
      ? 'Platoon Senior review'
      : status !== 'ANO_REVIEW'
        ? `ANO_REVIEW status (current status: ${status || 'unknown'})`
        : null;

  return { ready, seniorCompleted, platoonSeniorCompleted, pendingStage, currentCycle };
}
