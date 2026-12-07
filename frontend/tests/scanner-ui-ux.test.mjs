import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { appendLatestDiagnostics, LOCAL_DIAGNOSTIC_ROW_LIMIT, SUCCESS_CONFIRMATION_MS } from '../src/utils/scanCaptureTiming.mjs';

const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.css', import.meta.url), 'utf8');
const biometricController = readFileSync(new URL('../../backend/src/controllers/biometricVolunteer.controller.ts', import.meta.url), 'utf8');
const attendanceController = readFileSync(new URL('../../backend/src/controllers/attendance.controller.ts', import.meta.url), 'utf8');

test('diagnostics retain only the newest five rows and start collapsed', () => {
  const rows = Array.from({ length: 12 }, (_, index) => index + 1)
    .reduce((current, row) => appendLatestDiagnostics(current, row), []);
  assert.equal(LOCAL_DIAGNOSTIC_ROW_LIMIT, 5);
  assert.deepEqual(rows, [8, 9, 10, 11, 12]);
  assert.match(scanner, /const \[diagnosticsOpen, setDiagnosticsOpen\] = useState\(false\);/);
  assert.match(scanner, /aria-expanded=\{diagnosticsOpen\}/);
  assert.match(styles, /\.scanner-diagnostics-box\s*\{[^}]*height:\s*200px;[^}]*max-height:\s*200px;[^}]*overflow:\s*auto;/s);
});

test('scanner controls remain in a sticky viewport header and page updates do not move scroll position', () => {
  assert.match(scanner, /className="circular-scanner-header-actions"/);
  assert.match(scanner, /Switch to Manual/);
  assert.match(scanner, /End Attendance/);
  assert.match(scanner, /aria-label="Close scanner"/);
  assert.doesNotMatch(scanner, /scrollIntoView|window\.scrollTo|document\.scrollingElement/);
  assert.doesNotMatch(scanner, /\.focus\s*\(|autoFocus|scrollIntoView|scrollTo\s*\(|scrollTop/i);
  assert.match(styles, /\.circular-scanner-header\s*\{[^}]*position:\s*sticky;/s);
  assert.match(styles, /\.circular-scanner-backdrop\s*\{[^}]*overflow:\s*hidden;/s);
  assert.match(styles, /\.circular-scanner-shell\s*\{[^}]*height:\s*100dvh;[^}]*max-height:\s*100dvh;/s);
  assert.match(scanner, /root\.classList\.add\('scanner-page-lock'\);\s*body\.classList\.add\('scanner-page-lock'\)/);
  assert.match(styles, /html\.scanner-page-lock,[\s\S]*?body\.scanner-page-lock\s*\{[^}]*overflow:\s*hidden/s);
});

test('scanner fits circle and counters on one screen at narrow widths', () => {
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) minmax\(150px, 0\.72fr\)/);
  assert.match(styles, /@media \(max-width: 600px\)[\s\S]*?grid-template-columns:\s*minmax\(0, 2\.8fr\) minmax\(76px, 1fr\)/);
  assert.match(styles, /\.circular-scanner-body\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(styles, /\.circular-side-panel\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(styles, /\.circular-ring-wrapper\s*\{\s*width:\s*clamp\(150px, 22vh, 180px\)/);
});

test('end confirmation stops camera before closing and success returns to Ready after two seconds', () => {
  assert.equal(SUCCESS_CONFIRMATION_MS, 2000);
  assert.match(scanner, /const handleEndSession = async \(\) => \{[\s\S]*?stopCameraStream\(\);[\s\S]*?\/end/);
  assert.match(scanner, /onOpenReport\?\.\(session\.id\)/);
  assert.match(scanner, /}, SUCCESS_CONFIRMATION_MS\);/);
  assert.match(scanner, /setScannerState\('SUCCESS'\);\s*scheduleAutoReady\(\);/);
  assert.match(scanner, /attendanceConfirmation\(lastMatched\.regimentalNumber, lastMatched\.fullName\)/);
  assert.match(scanner, /Face seen → attendance saved: \$\{lastMatched\.faceToPresentMs\} ms/);
  assert.match(scanner, /\(lastMatched\.faceToPresentMs \/ 1000\)\.toFixed\(2\)/);
  assert.match(biometricController, /const frameSubmittedAt = performance\.now\(\);[\s\S]*?firstFaceSeenAt = frameSubmittedAt/);
  assert.match(attendanceController, /faceToPresentMs = faceSeenToPresentMs\(biometricProof\.firstFaceSeenAt\)/);
  assert.match(attendanceController, /faceToPresentMs !== undefined && isLocalScanDiagnosticsEnabled\(\)/);
  assert.match(scanner, /cameraRestartRequired && <button[\s\S]*?Restart camera/);
  assert.match(scanner, /if \(streamRef\.current\) setCameraRestartRequired\(false\)/);
});
