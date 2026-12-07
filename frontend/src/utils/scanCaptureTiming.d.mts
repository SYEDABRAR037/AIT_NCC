export const SCAN_FRAME_GAP_MS: number;
export const SCAN_POLL_INTERVAL_MS: number;
export const SUCCESS_CONFIRMATION_MS: number;
export const LOCAL_DIAGNOSTIC_ROW_LIMIT: number;
export function appendLatestDiagnostics<T>(previous: T[], row: T, limit?: number): T[];
export function expectedCaptureWindowMs(frameCount: number): number;
