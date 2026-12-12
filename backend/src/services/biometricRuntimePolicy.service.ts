const HOSTED_RUNTIME_MARKERS = [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
  'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
] as const;

type RuntimeEnvironment = Record<string, string | undefined>;

export type BiometricInferenceMode = 'LOCAL_LOOPBACK' | 'PRIVATE_HOSTED';

const isHostedRuntime = (env: RuntimeEnvironment): boolean => HOSTED_RUNTIME_MARKERS.some((name) => Boolean(env[name]));

function parsePostgresTarget(value: string | undefined): { host: string; port: number; database: string } | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const port = url.port ? Number(url.port) : 5432;
    const database = decodeURIComponent(url.pathname.replace(/^\//, '')).trim();
    if (!database || !Number.isInteger(port) || port < 1 || port > 65535
      || !['localhost', '127.0.0.1', '::1'].includes(host)) return null;
    return { host, port, database };
  } catch {
    return null;
  }
}

/**
 * Biometric volunteer processing is permitted only when both Prisma connection
 * URLs target the same loopback PostgreSQL database. This prevents a local
 * development process from using staging/production data under local opt-in.
 */
export function hasIsolatedLoopbackBiometricDatabase(env: RuntimeEnvironment = process.env): boolean {
  const runtime = parsePostgresTarget(env.DATABASE_URL);
  const direct = parsePostgresTarget(env.DIRECT_URL);
  return Boolean(runtime && direct
    && runtime.host === direct.host
    && runtime.port === direct.port
    && runtime.database === direct.database);
}

export function isLocalBiometricVolunteerRuntime(env: RuntimeEnvironment = process.env): boolean {
  const mode = env.BIOMETRIC_INFERENCE_MODE;
  return (mode === undefined || mode === 'LOCAL_LOOPBACK')
    && env.NODE_ENV === 'development'
    && env.BIOMETRICS_ENABLED === 'true'
    && env.BIOMETRIC_LOCAL_VOLUNTEER_MODE === 'true'
    && !isHostedRuntime(env)
    && hasIsolatedLoopbackBiometricDatabase(env);
}

/**
 * Private inference is an explicit hosted mode. It never falls back to the
 * local loopback URL and remains inert unless the deployment also opts into
 * the biometric runtime after the independent policy/provider gates clear.
 */
export function isPrivateHostedInferenceConfigured(env: RuntimeEnvironment = process.env): boolean {
  return env.BIOMETRIC_INFERENCE_MODE === 'PRIVATE_HOSTED'
    && env.NODE_ENV === 'production'
    && Boolean(env.RENDER)
    && Boolean(env.RENDER_SERVICE_ID);
}

export function isPrivateHostedInferenceRuntime(env: RuntimeEnvironment = process.env): boolean {
  return isPrivateHostedInferenceConfigured(env) && env.BIOMETRICS_ENABLED === 'true';
}

export function isBiometricInferenceRuntimeEnabled(env: RuntimeEnvironment = process.env): boolean {
  return isLocalBiometricVolunteerRuntime(env) || isPrivateHostedInferenceRuntime(env);
}

/** Parse the explicit mode without treating an invalid/private configuration as local. */
export function getBiometricInferenceMode(env: RuntimeEnvironment = process.env): BiometricInferenceMode | null {
  if (env.BIOMETRIC_INFERENCE_MODE === 'PRIVATE_HOSTED') {
    return isPrivateHostedInferenceConfigured(env) ? 'PRIVATE_HOSTED' : null;
  }
  if (env.BIOMETRIC_INFERENCE_MODE === 'LOCAL_LOOPBACK' || env.BIOMETRIC_INFERENCE_MODE === undefined) {
    return isLocalBiometricVolunteerRuntime(env) ? 'LOCAL_LOOPBACK' : null;
  }
  return null;
}
