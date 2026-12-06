import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appendLocalFaceMetrics, faceSeenToPresentMs } from '../services/localFaceMetrics.service';

async function run() {
  assert.equal(faceSeenToPresentMs(100, 2940), 2840);
  assert.equal(faceSeenToPresentMs(100, 99), 0);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ncc-local-face-metrics-'));
  const file = path.join(dir, 'metrics.jsonl');
  const base = { NODE_ENV: 'development', BIOMETRICS_ENABLED: 'true', BIOMETRIC_LOCAL_VOLUNTEER_MODE: 'true', LOCAL_FACE_DIAGNOSTICS: 'true', DATABASE_URL: 'postgresql://local:local@127.0.0.1:55432/local', LOCAL_FACE_METRICS_PATH: file };
  const metric = { verdict: 'NO_MATCH', detectionScore: 0.91, faceWidthPx: 120, faceHeightPx: 140, blur: 83, livenessScore: 0.7, bestMatchScore: 0.3, margin: 0.1, roundTripMs: 42, faceToPresentMs: 2840, confirmationState: '1_OF_3' };
  try {
    await appendLocalFaceMetrics([metric], { ...base, RENDER: 'true' });
    await appendLocalFaceMetrics([metric], { ...base, LOCAL_FACE_DIAGNOSTICS: 'false' });
    await assert.rejects(readFile(file));
    await appendLocalFaceMetrics([metric], base);
    const row = JSON.parse((await readFile(file, 'utf8')).trim());
    assert.equal(row.verdict, 'NO_MATCH');
    assert.equal(row.roundTripMs, 42);
    assert.equal(row.faceToPresentMs, 2840);
    assert.equal('embedding' in row, false);
    assert.equal('cadetId' in row, false);
    console.log('[PASS] Local scan metrics require development, explicit opt-in, local DB, and contain no identity or embedding fields.');
  } finally { await rm(dir, { recursive: true, force: true }); }
}
void run();
