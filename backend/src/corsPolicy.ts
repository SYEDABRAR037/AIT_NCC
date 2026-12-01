import cors from 'cors';
import { RequestHandler } from 'express';

export const DEFAULT_ALLOWED_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://ncc-aitpune.netlify.app',
] as const;

function normalizeOrigin(value: string): string {
  const trimmed = value.trim();
  const withoutTrailingSlashes = trimmed.replace(/\/+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(withoutTrailingSlashes);
  } catch {
    throw new Error('CORS_ORIGIN must contain valid HTTP(S) origins.');
  }

  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('CORS_ORIGIN must contain valid HTTP(S) origins.');
  }

  return parsed.origin;
}

export function parseCorsOrigins(
  configuredOrigins: string | undefined,
  fallbackOrigins: readonly string[] = DEFAULT_ALLOWED_CORS_ORIGINS,
): ReadonlySet<string> {
  const rawValues = configuredOrigins?.trim()
    ? configuredOrigins.split(',').map((origin) => origin.trim()).filter(Boolean)
    : [...fallbackOrigins];

  if (rawValues.length === 0) {
    throw new Error('CORS_ORIGIN must contain at least one valid HTTP(S) origin.');
  }

  return new Set(rawValues.map(normalizeOrigin));
}

export function isCorsOriginAllowed(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  if (!origin) return true;

  try {
    return allowedOrigins.has(normalizeOrigin(origin));
  } catch {
    return false;
  }
}

export function createCorsMiddleware(configuredOrigins: string | undefined): RequestHandler {
  const allowedOrigins = parseCorsOrigins(configuredOrigins);
  const corsHeaders = cors({
    origin: (origin, callback) => callback(null, Boolean(origin)),
    credentials: true,
  });

  return (req, res, next) => {
    const origin = req.get('Origin');
    if (!isCorsOriginAllowed(origin, allowedOrigins)) {
      return res.status(403).json({
        success: false,
        message: 'Request origin is not allowed.',
      });
    }

    return corsHeaders(req, res, next);
  };
}
