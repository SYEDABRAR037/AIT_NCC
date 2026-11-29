import { Request, Response, NextFunction } from 'express';

/**
 * Runtime API gate for legacy biometric routes. Deliberately independent of
 * environment variables and client UI: no provider is cleared for this app.
 * A future provider must replace this source-level deny only after review.
 */
export function denyUnclearedBiometricProvider(
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_PROVIDER_NOT_CLEARED',
    message: 'Biometric verification is unavailable. Use the authorized manual attendance workflow.',
  });
}
