export type RosterFrameDecision = {
  verdict: 'MATCH' | 'NO_MATCH' | 'SPOOF_SUSPECTED' | 'NO_FACE' | 'MULTIPLE_FACES' | 'LOW_QUALITY' | 'GALLERY_EMPTY' | 'MODEL_UNAVAILABLE' | 'SERVICE_UNAVAILABLE';
  pad_passed: boolean | null;
  matched_subject: string | null;
  confidence: number | null;
  margin: number | null;
  liveness_score: number | null;
  quality_score: number | null;
};

const VERDICTS = new Set<RosterFrameDecision['verdict']>([
  'MATCH', 'NO_MATCH', 'SPOOF_SUSPECTED', 'NO_FACE', 'MULTIPLE_FACES', 'LOW_QUALITY',
  'GALLERY_EMPTY', 'MODEL_UNAVAILABLE', 'SERVICE_UNAVAILABLE',
]);
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const finiteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** Strict parser for the local face-service's roster-identification response. */
export function parseRosterFrameDecision(input: unknown): RosterFrameDecision {
  if (!record(input)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  const keys = ['verdict', 'pad_passed', 'matched_subject', 'confidence', 'margin', 'liveness_score', 'quality_score'];
  if (Object.keys(input).length !== keys.length || keys.some((key) => !(key in input))) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (typeof input.verdict !== 'string' || !VERDICTS.has(input.verdict as RosterFrameDecision['verdict'])) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.pad_passed !== null && typeof input.pad_passed !== 'boolean') throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.matched_subject !== null && (typeof input.matched_subject !== 'string' || !input.matched_subject.trim())) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.confidence !== null && !finiteIn(input.confidence, -1, 1)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.margin !== null && !finiteIn(input.margin, 0, 2)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.liveness_score !== null && !finiteIn(input.liveness_score, 0, 1)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.quality_score !== null && !finiteIn(input.quality_score, 0, 1)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  if (input.verdict === 'MATCH') {
    if (input.pad_passed !== true || typeof input.matched_subject !== 'string' || !finiteIn(input.confidence, -1, 1)
      || !finiteIn(input.margin, 0, 2) || !finiteIn(input.liveness_score, 0, 1)
      || !finiteIn(input.quality_score, 0, 1)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  } else if (input.verdict === 'NO_MATCH') {
    if (input.pad_passed !== true || input.matched_subject !== null || !finiteIn(input.confidence, -1, 1)
      || !finiteIn(input.margin, 0, 2) || !finiteIn(input.liveness_score, 0, 1)
      || !finiteIn(input.quality_score, 0, 1)) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  } else if (input.verdict === 'SPOOF_SUSPECTED') {
    if (input.pad_passed !== false || input.matched_subject !== null || input.confidence !== null || input.margin !== null
      || !finiteIn(input.liveness_score, 0, 1) || input.quality_score !== null) throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  } else if (input.pad_passed !== null || input.matched_subject !== null || input.confidence !== null
    || input.margin !== null || input.liveness_score !== null || input.quality_score !== null) {
    throw new Error('ROSTER_FRAME_RESPONSE_INVALID');
  }
  return {
    verdict: input.verdict as RosterFrameDecision['verdict'],
    pad_passed: input.pad_passed as boolean | null,
    matched_subject: input.matched_subject as string | null,
    confidence: input.confidence as number | null,
    margin: input.margin as number | null,
    liveness_score: input.liveness_score as number | null,
    quality_score: input.quality_score as number | null,
  };
}

export type RosterConsensus =
  | { accepted: true; cadetId: string; votes: 2 | 3; confidence: number }
  | { accepted: false; votes: 0; confidence: null; reason: 'SPOOF_VETO' | 'NO_CONSENSUS' | 'INVALID_RESPONSE' };

/** Apply policy only to frame decisions that have already passed wire validation. */
export function evaluateParsedRosterIdentificationConsensus(decisions: RosterFrameDecision[]): RosterConsensus {
  if (decisions.length !== 3) return { accepted: false, votes: 0, confidence: null, reason: 'INVALID_RESPONSE' };
  if (decisions.some((decision) => decision.verdict === 'SPOOF_SUSPECTED')) return { accepted: false, votes: 0, confidence: null, reason: 'SPOOF_VETO' };

  const matches = new Map<string, number[]>();
  for (const decision of decisions) {
    if (decision.verdict !== 'MATCH' || decision.pad_passed !== true || !decision.matched_subject || decision.confidence === null) continue;
    const values = matches.get(decision.matched_subject) || [];
    values.push(decision.confidence);
    matches.set(decision.matched_subject, values);
  }
  const winners = [...matches.entries()].filter(([, scores]) => scores.length >= 2);
  if (winners.length !== 1) return { accepted: false, votes: 0, confidence: null, reason: 'NO_CONSENSUS' };
  const [cadetId, scores] = winners[0];
  const ordered = [...scores].sort((a, b) => a - b);
  const confidence = ordered.length === 2 ? (ordered[0] + ordered[1]) / 2 : ordered[1];
  return { accepted: true, cadetId, votes: scores.length as 2 | 3, confidence };
}

/** Any spoof suspicion vetoes the full scan; otherwise one identity needs two of three frames. */
export function evaluateRosterIdentificationConsensus(input: unknown): RosterConsensus {
  if (!Array.isArray(input) || input.length !== 3) return { accepted: false, votes: 0, confidence: null, reason: 'INVALID_RESPONSE' };
  let decisions: RosterFrameDecision[];
  try { decisions = input.map(parseRosterFrameDecision); }
  catch { return { accepted: false, votes: 0, confidence: null, reason: 'INVALID_RESPONSE' }; }
  return evaluateParsedRosterIdentificationConsensus(decisions);
}
