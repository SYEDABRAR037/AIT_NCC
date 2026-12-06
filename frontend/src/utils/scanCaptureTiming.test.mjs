import assert from 'node:assert/strict';
import { appendLatestDiagnostics, expectedCaptureWindowMs, LOCAL_DIAGNOSTIC_ROW_LIMIT, SCAN_FRAME_GAP_MS, SCAN_POLL_INTERVAL_MS, SUCCESS_CONFIRMATION_MS } from './scanCaptureTiming.mjs';

assert.equal(SCAN_FRAME_GAP_MS, 80);
assert.equal(SCAN_POLL_INTERVAL_MS, 200);
assert.equal(expectedCaptureWindowMs(3), 160);
assert.equal(SUCCESS_CONFIRMATION_MS, 2000);
assert.equal(LOCAL_DIAGNOSTIC_ROW_LIMIT, 5);
assert.deepEqual(appendLatestDiagnostics([1, 2, 3, 4, 5], 6), [2, 3, 4, 5, 6]);
assert.deepEqual(appendLatestDiagnostics([], 'frame'), ['frame']);
console.log('[PASS] Three-frame majority capture keeps a 160 ms inter-frame window, diagnostics are capped at five rows, and success reset is 2 seconds.');
