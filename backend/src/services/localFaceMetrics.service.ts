import { appendFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isLocalScanDiagnosticsEnabled } from './localFaceService.client';

export interface LocalFaceMetric {
  verdict: string;
  detectionScore: number | null;
  faceWidthPx: number | null;
  faceHeightPx: number | null;
  blur: number | null;
  livenessScore: number | null;
  bestMatchScore: number | null;
  margin: number | null;
  roundTripMs: number;
  faceToPresentMs?: number | null;
  confirmationState: string;
  blinkState?: string | null;
}

const numberOrNull = (value: unknown): number | null => Number.isFinite(value) ? Number(value) : null;

export function faceSeenToPresentMs(firstFaceSeenAt: number, markedAt = performance.now()): number {
  if (!Number.isFinite(firstFaceSeenAt) || !Number.isFinite(markedAt) || markedAt < firstFaceSeenAt) return 0;
  return Math.round(markedAt - firstFaceSeenAt);
}

/** Append metrics only in explicitly opted-in, loopback-only local development. Never includes images, embeddings, names, or IDs. */
export async function appendLocalFaceMetrics(metrics: LocalFaceMetric[], env = process.env): Promise<void> {
  if (!isLocalScanDiagnosticsEnabled(env)) return;
  const file = path.resolve(env.LOCAL_FACE_METRICS_PATH || path.join(process.cwd(), '.local', 'scan-metrics.jsonl'));
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const rows = metrics.map((metric) => ({ timestamp: new Date().toISOString(), ...metric,
    detectionScore: numberOrNull(metric.detectionScore), faceWidthPx: numberOrNull(metric.faceWidthPx),
    faceHeightPx: numberOrNull(metric.faceHeightPx), blur: numberOrNull(metric.blur),
    livenessScore: numberOrNull(metric.livenessScore), bestMatchScore: numberOrNull(metric.bestMatchScore),
    margin: numberOrNull(metric.margin), roundTripMs: Math.max(0, Math.round(metric.roundTripMs)),
    ...(metric.faceToPresentMs !== undefined ? { faceToPresentMs: numberOrNull(metric.faceToPresentMs) } : {}),
    ...(metric.blinkState !== undefined ? { blinkState: metric.blinkState } : {}),
  }));
  await appendFile(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}
