export interface FrameMatchDecision { verdict: string; matched_subject?: string | null; confidence?: number | null }

export function configuredScanFrameCount(raw = process.env.SCAN_CONFIRM_FRAMES): number {
  const value = raw === undefined ? 3 : Number(raw);
  if (!Number.isInteger(value) || value < 3 || value > 9 || value % 2 === 0) {
    throw new Error('SCAN_CONFIRM_FRAMES must be an odd integer from 3 to 9.');
  }
  return value;
}

export function confirmScanFrames(decisions: FrameMatchDecision[]): { subjectId: string; votes: number; required: number } | null {
  const requiredFrames = configuredScanFrameCount();
  if (decisions.length !== requiredFrames) return null;
  const votes = new Map<string, number>();
  for (const decision of decisions) {
    if (decision.verdict === 'MATCH' && typeof decision.matched_subject === 'string' && decision.matched_subject.length > 0) {
      votes.set(decision.matched_subject, (votes.get(decision.matched_subject) || 0) + 1);
    }
  }
  const requiredVotes = Math.floor(requiredFrames / 2) + 1;
  const winners = [...votes.entries()].filter(([, count]) => count >= requiredVotes);
  return winners.length === 1 ? { subjectId: winners[0][0], votes: winners[0][1], required: requiredVotes } : null;
}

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
