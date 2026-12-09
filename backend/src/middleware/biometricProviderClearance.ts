import { Request, Response, NextFunction } from 'express';
import { isLocalBiometricVolunteerRuntime } from '../services/biometricRuntimePolicy.service';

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
  // Local volunteer processing requires explicit opt-in, no hosted-runtime
  // marker, and both Prisma URLs pinned to the same loopback database.
  if (isLocalBiometricVolunteerRuntime()) { next(); return; }
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_PROVIDER_NOT_CLEARED',
    message: 'Biometric verification is unavailable. Use the authorized manual attendance workflow.',
  });
}
