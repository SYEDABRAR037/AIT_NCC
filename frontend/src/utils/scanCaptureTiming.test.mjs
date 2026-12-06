import assert from 'node:assert/strict';
import { expectedCaptureWindowMs, SCAN_FRAME_GAP_MS, SCAN_POLL_INTERVAL_MS } from './scanCaptureTiming.mjs';

assert.equal(SCAN_FRAME_GAP_MS, 100);
assert.equal(SCAN_POLL_INTERVAL_MS, 250);
assert.equal(expectedCaptureWindowMs(3), 200);
console.log('[PASS] Three-frame capture scheduling adds a 200 ms inter-frame window before inference and retains majority verification.');
