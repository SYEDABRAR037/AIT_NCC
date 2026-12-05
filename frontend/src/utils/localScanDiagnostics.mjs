const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function shouldShowLocalScanDiagnostics({ enabled, apiBaseUrl, pageHostname }) {
  if (!enabled || !LOOPBACK.has(String(pageHostname || '').toLowerCase())) return false;
  try {
    const api = new URL(apiBaseUrl);
    return api.protocol === 'http:' && LOOPBACK.has(api.hostname.toLowerCase());
  } catch { return false; }
}
