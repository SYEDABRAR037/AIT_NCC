import { Request, Response, NextFunction } from 'express';

/**
 * Runtime API gate for legacy biometric routes. Deliberately independent of
 * environment variables and client UI: no provider is cleared for this app.
 * A future provider must replace this source-level deny only after review.
 */
export function denyUnclearedBiometricProvider(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  // Real models are usable only for an explicitly opted-in local volunteer
  // session. Hosted platforms, tests, and production remain source-level deny.
  const hosted = [
    'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
    'AWS_EXECUTION_ENV', 'AWS_LAMBDA_FUNCTION_NAME', 'K_SERVICE', 'GAE_ENV', 'DYNO',
    'WEBSITE_INSTANCE_ID', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT',
  ]
    .some((name) => Boolean(process.env[name]));
  const localVolunteer = process.env.NODE_ENV === 'development'
    && process.env.BIOMETRICS_ENABLED === 'true'
    && process.env.BIOMETRIC_LOCAL_VOLUNTEER_MODE === 'true'
    && !hosted;
  if (localVolunteer) { next(); return; }
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_PROVIDER_NOT_CLEARED',
    message: 'Biometric verification is unavailable. Use the authorized manual attendance workflow.',
  });
}
