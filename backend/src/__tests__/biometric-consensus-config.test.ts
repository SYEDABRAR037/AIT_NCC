import assert from 'node:assert/strict';
import { confirmScanFrames, configuredScanFrameCount } from '../services/biometricConsensus.service';

const previous = process.env.SCAN_CONFIRM_FRAMES;
try {
  delete process.env.SCAN_CONFIRM_FRAMES;
  assert.equal(configuredScanFrameCount(), 3);
  assert.deepEqual(confirmScanFrames([
    { verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' },
    { verdict: 'NO_MATCH' },
    { verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' },
  ]), { subjectId: 'synthetic-cadet-a', votes: 2, required: 2 });
  process.env.SCAN_CONFIRM_FRAMES = '5';
  assert.equal(configuredScanFrameCount(), 5);
  assert.deepEqual(confirmScanFrames([
    { verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' },
    { verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' },
    { verdict: 'NO_MATCH' },
    { verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' },
    { verdict: 'NO_MATCH' },
  ]), { subjectId: 'synthetic-cadet-a', votes: 3, required: 3 });
  assert.equal(confirmScanFrames([{ verdict: 'MATCH', matched_subject: 'synthetic-cadet-a' }]), null);
  for (const invalid of ['2', '4', '10', 'nope']) {
    assert.throws(() => configuredScanFrameCount(invalid), /odd integer from 3 to 9/);
  }
  console.log('[PASS] Scan frame count remains a strict odd-frame majority and fails closed on invalid configuration.');
} finally {
  if (previous === undefined) delete process.env.SCAN_CONFIRM_FRAMES;
  else process.env.SCAN_CONFIRM_FRAMES = previous;
}
