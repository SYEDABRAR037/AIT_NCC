const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const HOSTED_MARKERS = [
  'RENDER', 'RENDER_SERVICE_ID', 'NETLIFY', 'CONTEXT', 'VERCEL', 'VERCEL_ENV',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
];

export interface LocalMailSinkConfig {
  host: '127.0.0.1';
  port: 1025;
  from: string;
}

/**
 * Local OTP capture is opt-in and only works in an unhosted development process
 * whose configured database is explicitly on loopback. The flag can never make
 * a remote or hosted runtime eligible.
 */
export function resolveLocalMailSinkConfig(
  env: Readonly<Record<string, string | undefined>>,
): LocalMailSinkConfig | null {
  const enabled = env.NCC_LOCAL_MAIL_SINK_ENABLED;
  if (!enabled || enabled === 'false') return null;
  if (enabled !== 'true') throw new Error('NCC_LOCAL_MAIL_SINK_ENABLED must be exactly true or false.');
  if (env.NODE_ENV !== 'development') throw new Error('Local mail sink requires NODE_ENV=development.');
  if (HOSTED_MARKERS.some((key) => Boolean(env[key]?.trim()))) {
    throw new Error('Local mail sink is forbidden in hosted runtimes.');
  }

  let databaseUrl: URL;
  try { databaseUrl = new URL(env.DATABASE_URL || ''); }
  catch { throw new Error('Local mail sink requires a valid loopback DATABASE_URL.'); }
  if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)
      || !LOCAL_HOSTS.has(databaseUrl.hostname.toLowerCase())) {
    throw new Error('Local mail sink requires a loopback PostgreSQL DATABASE_URL.');
  }

  const host = (env.NCC_LOCAL_MAIL_SINK_SMTP_HOST || '127.0.0.1').toLowerCase();
  const port = Number(env.NCC_LOCAL_MAIL_SINK_SMTP_PORT || '1025');
  if (!LOCAL_HOSTS.has(host) || host !== '127.0.0.1' || port !== 1025) {
    throw new Error('Local mail sink must use 127.0.0.1:1025.');
  }
  if (env.BREVO_API_KEY || env.RECOVERY_RELAY_SECRET) {
    throw new Error('Local mail sink cannot run with external email provider credentials.');
  }
  if (env.SMTP_HOST || env.SMTP_PORT || env.SMTP_USER || env.SMTP_PASSWORD || env.GMAIL_APP_PASSWORD || env.MAIL_PASSWORD) {
    throw new Error('Local mail sink cannot run with general SMTP credentials or endpoints configured.');
  }
  return { host: '127.0.0.1', port: 1025, from: 'AIT NCC Local Test <no-reply@ncc.local.test>' };
}

export function assertLocalMailSinkPolicy(env: Readonly<Record<string, string | undefined>>): void {
  resolveLocalMailSinkConfig(env);
}

export function isLocalMailSinkRecipient(recipientEmail: string): boolean {
  return /^[^\s@]+@ncc\.local\.test$/i.test(recipientEmail.trim());
}
