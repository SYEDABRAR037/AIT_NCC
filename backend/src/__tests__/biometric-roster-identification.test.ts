import './test-isolation-guard';
import assert from 'node:assert/strict';
import { evaluateRosterIdentificationConsensus, parseRosterFrameDecision } from '../services/biometricRosterIdentification.service';

const decision = (verdict: string, matchedSubject: string | null = null, confidence: number | null = null) => ({
  verdict,
  pad_passed: verdict === 'MATCH' || verdict === 'NO_MATCH' ? true : verdict === 'SPOOF_SUSPECTED' ? false : null,
  matched_subject: matchedSubject,
  confidence,
  margin: verdict === 'MATCH' || verdict === 'NO_MATCH' ? 0.2 : null,
  quality_score: verdict === 'MATCH' || verdict === 'NO_MATCH' ? 0.9 : null,
  liveness_score: verdict === 'MATCH' || verdict === 'NO_MATCH' || verdict === 'SPOOF_SUSPECTED' ? 0.9 : null,
});
const rejectionReason = (input: unknown) => {
  const result = evaluateRosterIdentificationConsensus(input);
  assert.equal(result.accepted, false);
  return result.accepted ? null : result.reason;
};

function run(): void {
  const matchA = decision('MATCH', 'SYNTH-A', 0.91);
  const matchB = decision('MATCH', 'SYNTH-A', 0.89);
  const noFace = decision('NO_FACE');
  assert.equal(parseRosterFrameDecision(matchA).matched_subject, 'SYNTH-A');
  assert.deepEqual(evaluateRosterIdentificationConsensus([matchA, matchB, noFace]), {
    accepted: true, cadetId: 'SYNTH-A', votes: 2, confidence: 0.9,
  });
  assert.equal(rejectionReason([matchA, decision('SPOOF_SUSPECTED'), matchB]), 'SPOOF_VETO');
  assert.equal(rejectionReason([matchA, decision('MATCH', 'SYNTH-B', 0.92), noFace]), 'NO_CONSENSUS');
  assert.equal(rejectionReason([matchA, noFace]), 'INVALID_RESPONSE');
  assert.equal(rejectionReason([decision('MATCH', 'SYNTH-A', Number.NaN), matchB, noFace]), 'INVALID_RESPONSE');
  assert.throws(() => parseRosterFrameDecision({ ...matchA, embedding: Array(128).fill(0.1) }), /ROSTER_FRAME_RESPONSE_INVALID/);
  console.log('[PASS] Roster 1:N response validation, distinct-identity consensus, 2-of-3 matching, and whole-scan spoof veto.');
}

run();
