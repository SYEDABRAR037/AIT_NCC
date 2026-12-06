export const SCAN_FRAME_GAP_MS = 100;
export const SCAN_POLL_INTERVAL_MS = 250;

export function expectedCaptureWindowMs(frameCount) {
  return Math.max(0, frameCount - 1) * SCAN_FRAME_GAP_MS;
}
