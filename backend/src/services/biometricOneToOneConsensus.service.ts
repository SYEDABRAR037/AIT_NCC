import { OneToOneVerificationResult, parseOneToOneVerificationResult } from './localFaceService.client';

export type OneToOneConsensusDecision = {
  accepted: boolean;
  votes: number;
  confidence: number | null;
  reason: 'MATCH' | 'PAD_FAILURE' | 'INSUFFICIENT_MATCHES' | 'INVALID_RESPONSE';
};

/**
 * Conservative selected-subject policy: any explicit spoof suspicion vetoes
 * the complete scan. Otherwise, at least two PAD-passed MATCH frames are
 * required. PAD-failed and malformed frames never contribute a vote.
 */
export function evaluateOneToOneConsensus(input: unknown): OneToOneConsensusDecision {
  let result: OneToOneVerificationResult;
  try {
    result = parseOneToOneVerificationResult(input);
  } catch {
    return { accepted: false, votes: 0, confidence: null, reason: 'INVALID_RESPONSE' };
  }

  const spoofSuspected = result.results.some((frame) => frame.verdict === 'SPOOF_SUSPECTED');
  if (spoofSuspected) {
    return { accepted: false, votes: 0, confidence: null, reason: 'PAD_FAILURE' };
  }

  const matches = result.results.filter((frame) => frame.verdict === 'MATCH' && frame.pad_passed === true);
  if (matches.length >= 2) {
    const confidences = matches.map((frame) => frame.confidence as number).sort((a, b) => a - b);
    return {
      accepted: true,
      votes: matches.length,
      confidence: confidences[Math.floor(confidences.length / 2)],
      reason: 'MATCH',
    };
  }

  const padFailed = result.results.some((frame) => frame.verdict === 'SPOOF_SUSPECTED' || frame.pad_passed === false);
  return {
    accepted: false,
    votes: matches.length,
    confidence: null,
    reason: padFailed ? 'PAD_FAILURE' : 'INSUFFICIENT_MATCHES',
  };
}
