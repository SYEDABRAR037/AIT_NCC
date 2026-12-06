import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeLocalFrameDiagnostic, shouldShowLocalScanDiagnostics } from '../src/utils/localScanDiagnostics.mjs';
import { scannerFailureTitle } from '../src/utils/activeLivenessUi.mjs';

const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');

test('local diagnostic rows normalize all per-frame values and blink state without sensitive fields', () => {
  const row = normalizeLocalFrameDiagnostic({
    verdict: 'FACE_BACKLIT', detection_score: 0.987, face_width_px: 268, face_height_px: 398,
    blur_metric: 37.073, liveness_score: 0.12, confidence: 0.2, margin: 0.01,
    roundTripMs: 53, blink_state: 'NOT_STARTED', embedding: Array(128).fill(1), image: 'ignored',
  }, 'ERROR', 80, 'FAILED');
  assert.deepEqual(row, {
    verdict: 'FACE_BACKLIT', detectionScore: 0.987, faceWidthPx: 268, faceHeightPx: 398,
    blur: 37.073, livenessScore: 0.12, bestMatchScore: 0.2, margin: 0.01,
    roundTripMs: 53, faceToPresentMs: null, confirmationState: 'FRAME_REJECTED', blinkState: 'NOT_STARTED',
  });
  assert.equal(Object.hasOwn(row, 'embedding'), false);
});

test('diagnostics stay local-only and the scanner appends both challenge and match frames', () => {
  assert.equal(shouldShowLocalScanDiagnostics({ enabled: true, apiBaseUrl: 'http://127.0.0.1:3001', pageHostname: 'localhost' }), true);
  assert.equal(shouldShowLocalScanDiagnostics({ enabled: false, apiBaseUrl: 'http://127.0.0.1:3001', pageHostname: 'localhost' }), false);
  assert.equal(shouldShowLocalScanDiagnostics({ enabled: true, apiBaseUrl: 'https://api.example.test', pageHostname: 'localhost' }), false);
  assert.match(scanner, /appendLocalFrameDiagnostic\(data\?\.diagnostics, code/);
  assert.match(scanner, /for \(const diagnostic of data\.diagnostics\)/);
  assert.match(scanner, /'Blink'/);
  assert.match(scanner, /row\.blinkState/);
});

test('scanner failure headings name the actual failed check', () => {
  assert.match(scannerFailureTitle('BLINK_NOT_DETECTED'), /blink/i);
  assert.match(scannerFailureTitle('FACE_BACKLIT'), /bright background/i);
  assert.match(scannerFailureTitle('MATCH_SCORE_LOW'), /match score low/i);
  assert.match(scannerFailureTitle('SPOOF_SUSPECTED'), /spoof/i);
});
