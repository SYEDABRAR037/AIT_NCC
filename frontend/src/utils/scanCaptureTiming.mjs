// Keep consensus frames close together; the backend still performs the same
// configured odd-frame majority vote (normally 3 frames).
export const SCAN_FRAME_GAP_MS = 80;
export const SCAN_POLL_INTERVAL_MS = 200;
export const SUCCESS_CONFIRMATION_MS = 2000;
export const LOCAL_DIAGNOSTIC_ROW_LIMIT = 5;

export function appendLatestDiagnostics(previous, row, limit = LOCAL_DIAGNOSTIC_ROW_LIMIT) {
  return [...previous, row].slice(-Math.max(1, limit));
}

export function expectedCaptureWindowMs(frameCount) {
  return Math.max(0, frameCount - 1) * SCAN_FRAME_GAP_MS;
}
