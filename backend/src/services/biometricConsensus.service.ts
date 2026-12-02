export interface FrameMatchDecision { verdict: string; matched_subject?: string | null; confidence?: number | null }

/** Accept only two or more independent MATCH decisions for the same subject. */
export function confirmTwoOfThree(decisions: FrameMatchDecision[]): { subjectId: string; votes: number } | null {
  if (decisions.length !== 3) return null;
  const votes = new Map<string, number>();
  for (const decision of decisions) {
    if (decision.verdict === 'MATCH' && typeof decision.matched_subject === 'string' && decision.matched_subject.length > 0) {
      votes.set(decision.matched_subject, (votes.get(decision.matched_subject) || 0) + 1);
    }
  }
  const winners = [...votes.entries()].filter(([, count]) => count >= 2);
  return winners.length === 1 ? { subjectId: winners[0][0], votes: winners[0][1] } : null;
}
