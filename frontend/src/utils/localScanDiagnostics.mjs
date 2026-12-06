const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function shouldShowLocalScanDiagnostics({ enabled, apiBaseUrl, pageHostname }) {
  if (!enabled || !LOOPBACK.has(String(pageHostname || '').toLowerCase())) return false;
  try {
    const api = new URL(apiBaseUrl);
    return api.protocol === 'http:' && LOOPBACK.has(api.hostname.toLowerCase());
  } catch { return false; }
}

export function normalizeLocalFrameDiagnostic(diagnostics, fallbackVerdict, roundTripMs, fallbackBlinkState) {
  const finite = (...values) => {
    const value = values.find((item) => Number.isFinite(item));
    return value === undefined ? null : Number(value);
  };
  return {
    verdict: String(diagnostics?.verdict || fallbackVerdict),
    detectionScore: finite(diagnostics?.detectionScore, diagnostics?.detection_score),
    faceWidthPx: finite(diagnostics?.faceWidthPx, diagnostics?.face_width_px),
    faceHeightPx: finite(diagnostics?.faceHeightPx, diagnostics?.face_height_px),
    blur: finite(diagnostics?.blur, diagnostics?.blurMetric, diagnostics?.blur_metric),
    livenessScore: finite(diagnostics?.livenessScore, diagnostics?.liveness_score),
    bestMatchScore: finite(diagnostics?.bestMatchScore, diagnostics?.confidence),
    margin: finite(diagnostics?.margin),
    roundTripMs: finite(diagnostics?.roundTripMs) ?? Math.max(0, Math.round(roundTripMs)),
    faceToPresentMs: finite(diagnostics?.faceToPresentMs),
    confirmationState: String(diagnostics?.confirmationState || diagnostics?.confirmation_state || 'FRAME_REJECTED'),
    blinkState: String(diagnostics?.blinkState || diagnostics?.blink_state || fallbackBlinkState),
  };
}
