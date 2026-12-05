import { decryptBiometricPayload, loadBiometricKeyring } from './biometricCrypto.service';

const hostedRuntime = (env = process.env) => [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
].some((name) => Boolean(env[name]));

export function isLocalScanDiagnosticsEnabled(env = process.env): boolean {
  if (env.NODE_ENV !== 'development' || env.BIOMETRICS_ENABLED !== 'true'
    || env.BIOMETRIC_LOCAL_VOLUNTEER_MODE !== 'true' || env.LOCAL_FACE_DIAGNOSTICS !== 'true'
    || hostedRuntime(env)) return false;
  try {
    const url = new URL(env.DATABASE_URL || '');
    return url.protocol === 'postgresql:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  } catch { return false; }
}

export function isLocalBiometricVolunteerEnabled(): boolean {
  return process.env.NODE_ENV === 'development'
    && process.env.BIOMETRICS_ENABLED === 'true'
    && process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE === 'true'
    && !hostedRuntime();
}

function faceServiceConfig(): { baseUrl: string; secret: string } {
  if (!isLocalBiometricVolunteerEnabled()) throw new Error('BIOMETRIC_PROVIDER_NOT_CLEARED');
  const baseUrl = (process.env.FACE_SERVICE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
  const secret = process.env.FACE_SERVICE_SECRET || '';
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(baseUrl) || secret.length < 32) {
    throw new Error('LOCAL_FACE_SERVICE_CONFIG_INVALID');
  }
  return { baseUrl, secret };
}

export async function postFrame(path: string, frame: Buffer): Promise<any> {
  const { baseUrl, secret } = faceServiceConfig();
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', 'x-service-secret': secret },
    body: new Uint8Array(frame),
    signal: AbortSignal.timeout(12_000),
  });
  const result: any = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result?.detail?.code || 'FACE_SERVICE_UNAVAILABLE'), { status: response.status, diagnostics: result?.detail?.diagnostics });
  return result;
}

export async function replaceLocalGallery(sessionId: string, rows: Array<{ cadetId: string; descriptor: string }>): Promise<void> {
  const { baseUrl, secret } = faceServiceConfig();
  const keyring = loadBiometricKeyring();
  const templates = rows.map((row) => ({
    cadet_id: row.cadetId,
    embedding: decryptBiometricPayload(row.descriptor, row.cadetId, keyring).descriptor,
  }));
  const response = await fetch(`${baseUrl}/sessions/${encodeURIComponent(sessionId)}/gallery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-service-secret': secret },
    body: JSON.stringify({ templates, expires_in_seconds: 900 }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error('FACE_GALLERY_LOAD_FAILED');
}

export async function clearLocalGallery(sessionId: string): Promise<void> {
  try {
    const { baseUrl, secret } = faceServiceConfig();
    await fetch(`${baseUrl}/sessions/${encodeURIComponent(sessionId)}/gallery`, {
      method: 'DELETE', headers: { 'x-service-secret': secret }, signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
  } catch { /* Service shutdown must never change persisted session closure. */ }
}
