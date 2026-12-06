import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.css', import.meta.url), 'utf8');

test('scanner diagnostics are collapsed by default and bounded to a scrollable 200px panel', () => {
  assert.match(scanner, /const \[diagnosticsOpen, setDiagnosticsOpen\] = useState<boolean>\(false\)/);
  assert.match(scanner, /aria-expanded=\{diagnosticsOpen\}/);
  assert.match(scanner, /aria-controls="scanner-diagnostics-details"/);
  assert.match(scanner, /id="scanner-diagnostics-details" className="scanner-diagnostics-box"/);
  assert.match(styles, /\.scanner-diagnostics-box\s*\{[^}]*height:\s*200px;[^}]*max-height:\s*200px;[^}]*overflow:\s*auto;/s);
});

test('scanner controls stay in a sticky top bar and the screen uses a viewport sized layout', () => {
  assert.match(scanner, /className="circular-scanner-header-actions"/);
  assert.match(scanner, /Switch to Manual/);
  assert.match(scanner, /End Attendance/);
  assert.match(scanner, /aria-label="Close scanner"/);
  assert.match(styles, /\.circular-scanner-header\s*\{[^}]*position:\s*sticky;/s);
  assert.match(styles, /\.circular-scanner-shell\s*\{[^}]*height:\s*100dvh;[^}]*max-height:\s*100dvh;/s);
  assert.match(styles, /\.circular-scanner-backdrop\s*\{[^}]*overflow:\s*hidden;/s);
  assert.match(styles, /grid-template-columns:\s*minmax\(320px, 1\.35fr\) minmax\(280px, 0\.95fr\)/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?grid-template-columns: 1fr;/);
});

test('scanner code does not move focus or page scroll as state updates arrive', () => {
  assert.doesNotMatch(scanner, /scrollIntoView|window\.scrollTo|document\.scrollingElement/);
  assert.doesNotMatch(scanner, /\.focus\s*\(|autoFocus|scrollIntoView|scrollTo\s*\(|scrollTop/i);
});

test('ending asks for confirmation, stops the camera, and offers camera restart after failure', () => {
  assert.match(scanner, /window\.confirm\('End this attendance session\?/);
  assert.match(scanner, /const cameraWasLive = Boolean\(streamRef\.current\);[\s\S]*?stopCameraStream\(\);[\s\S]*?\/end/);
  assert.match(scanner, /setCameraRestartRequired\(cameraWasLive\)/);
  assert.match(scanner, /cameraRestartRequired && \([\s\S]*?Restart camera/);
  assert.match(scanner, /const handleRestartCamera = async/);
});

test('attendance confirmation uses the required text and resets after two seconds', () => {
  assert.match(scanner, /const SUCCESS_CONFIRMATION_MS = 2000/);
  assert.match(scanner, /\}, SUCCESS_CONFIRMATION_MS\);/);
  assert.match(scanner, /\$\{lastMatched\.regimentalNumber\} — \$\{lastMatched\.fullName\} — Marked Present/);
  assert.match(scanner, /setScannerState\('SUCCESS'\);[\s\S]*?scheduleAutoReady\(\)/);
  assert.match(scanner, /Simulation preview — no attendance recorded/);
});
