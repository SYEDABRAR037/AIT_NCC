export function shouldShowLocalScanDiagnostics(input: {
  enabled: boolean;
  apiBaseUrl: string;
  pageHostname: string;
}): boolean;
export function normalizeLocalFrameDiagnostic(
  diagnostics: Record<string, unknown> | null | undefined,
  fallbackVerdict: string,
  roundTripMs: number,
  fallbackBlinkState: string,
): {
  verdict: string; detectionScore: number | null; faceWidthPx: number | null; faceHeightPx: number | null;
  blur: number | null; livenessScore: number | null; bestMatchScore: number | null; margin: number | null;
  roundTripMs: number; faceToPresentMs: number | null; confirmationState: string; blinkState: string;
};
