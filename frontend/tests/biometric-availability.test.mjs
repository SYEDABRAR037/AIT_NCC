import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scanner = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const circularScanner = readFileSync(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8');
const localReadiness = readFileSync(new URL('../src/utils/localBiometricReadiness.mjs', import.meta.url), 'utf8');
const enrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
const cadetBiometricCard = readFileSync(new URL('../src/components/attendance/CadetBiometricStatusCard.tsx', import.meta.url), 'utf8');
const cadetProfile = readFileSync(new URL('../src/components/shells/CadetProfileView.tsx', import.meta.url), 'utf8');
const joinNcc = readFileSync(new URL('../src/components/home/JoinNCC.tsx', import.meta.url), 'utf8');
const adminDirectory = readFileSync(new URL('../src/components/shells/RoleShellView.tsx', import.meta.url), 'utf8');
const accountSecurity = readFileSync(new URL('../src/components/shells/AccountSecurityView.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles/index.css', import.meta.url), 'utf8');

test('scanner remains camera-free and uses only the authorized manual attendance route', () => {
  assert.doesNotMatch(scanner, /getUserMedia|face-api|verify-face|eligible-biometrics|verification-challenge/);
  assert.match(scanner, /eligible-cadets/);
  assert.match(scanner, /sessions\/\$\{session\.id\}\/mark/);
  assert.match(scanner, /Biometric verification unavailable/);
  assert.match(scanner, /MANUAL ATTENDANCE MODE/);
  assert.doesNotMatch(adminDirectory, /LIVE FACE SCANNER|OPEN FACIAL SCANNER|verify facial biometrics/i);
  assert.match(adminDirectory, /OPEN MANUAL ATTENDANCE/);
});

test('manual attendance hides biometric information when local scanner readiness is healthy', () => {
  assert.match(scanner, /const showBiometricAttention = !localDevelopmentUi \|\| Boolean\(localReadiness && !localScannerReady\);/);
  assert.match(scanner, /\{showBiometricAttention && <div role="status"/);
  assert.doesNotMatch(scanner, /Local volunteer scanner ready|Local face service and models are ready|The enrolled-cadet gallery and scanner lease are checked when the scanner opens/);
  assert.match(scanner, /\{localScannerReady && !sessionClosed && \(/);
  assert.match(scanner, /MANUAL ATTENDANCE MODE/);
});

test('face enrollment camera and submission require an explicit local volunteer build and cadet consent', () => {
  assert.match(enrollment, /import\.meta\.env\.DEV/);
  assert.match(enrollment, /isLocalVolunteerUiEnabled\(/);
  assert.match(localReadiness, /flag === 'true'/);
  assert.match(enrollment, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(enrollment, /statusData\?\.hasActiveConsent/);
  assert.match(enrollment, /enroll\/analyze-sample/);
  assert.match(enrollment, /setSamples\(\(previous\) => \[\.\.\.previous, frame\]\)/);
  assert.match(enrollment, /const stopCamera = useCallback\(\(\) => \{[\s\S]*?setPreviewOnly\(false\);\s*\}, \[\]\)/, 'stopping the camera retains already captured samples');
  assert.match(enrollment, /samples\.length === sampleCount \? 'enroll' : 'start'/, 'captured samples remain available to Enroll after Stop camera');
  assert.match(enrollment, /attendance\/biometrics\/enroll/);
  assert.match(enrollment, /streamRef\.current\?\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(enrollment, /const close = useCallback\(\(\) => \{ setCaptureStarted\(false\); stopCamera\(\)/);
  assert.match(enrollment, /cadet must grant consent from their own account/);
  assert.match(enrollment, /Local development and volunteer testing only/);
  assert.match(enrollment, /Manual attendance remains available/);
  assert.doesNotMatch(enrollment, /faceapi|loadFromUri|detectAllFaces/);
});

test('enrollment dialog fits the viewport and keeps controls, progress, and keyboard access visible', () => {
  assert.match(enrollment, /face-enrollment-layout/);
  assert.match(enrollment, /face-enrollment-status-row/);
  assert.match(enrollment, /face-enrollment-segments/);
  assert.match(enrollment, /aria-live="polite" aria-atomic="true"/);
  assert.match(enrollment, /event\.key === 'Escape'/);
  assert.match(enrollment, /querySelectorAll<HTMLElement>/);
  assert.match(enrollment, /Test camera \(preview only\)/);
  assert.match(styles, /\.face-enrollment-dialog\s*\{[^}]*max-height:\s*92vh/s);
  assert.match(styles, /\.face-enrollment-header\s*\{[^}]*position:\s*sticky/s);
  assert.match(styles, /\.face-enrollment-footer\s*\{[^}]*position:\s*sticky/s);
  assert.match(styles, /@media \(max-width: 768px\)\s*\{\s*\.face-enrollment-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(styles, /\.face-enrollment-primary[\s\S]*?min-height:\s*44px/);
  assert.match(styles, /width:\s*min\(960px, calc\(100vw - 32px\)\)/);
  assert.match(styles, /max-width:\s*min\(960px, calc\(100vw - 32px\)\)/);
  assert.match(styles, /\.face-enrollment-dialog\s*\{[^}]*overflow-x:\s*hidden/s);
  assert.match(styles, /\.face-enrollment-content\s*\{[^}]*overflow-y:\s*auto/s);
});

test('successful enrollment displays the regimental confirmation, refreshes profile status, and closes automatically', () => {
  assert.match(enrollment, /Face enrolled successfully — \{regimentalNumber/);
  assert.match(enrollment, /window\.setTimeout\(close, 3500\)/);
  assert.match(enrollment, /enrollmentStatus: 'ENROLLED'[\s\S]*?enrolledAt: data\.enrolledAt/);
  assert.match(cadetBiometricCard, /Face attendance: \{enrollmentStatus === 'ENROLLED'/);
  assert.match(cadetBiometricCard, /timeZone:\s*'Asia\/Kolkata'/);
});

test('cadet profile offers own enrollment only after consent and local readiness, and reports enrollment date', () => {
  assert.match(cadetProfile, /auth\.user\?\.role === 'CADET' && String\(auth\.user\?\.id\) === String\(displayUser\?\.id\)/);
  assert.match(cadetProfile, /cadetId=\{String\(auth\.user\.id\)\}/);
  assert.match(cadetBiometricCard, /hasConsent && enrollmentStatus !== 'ENROLLED' && localReadiness\?\.reason === 'READY'/);
  assert.match(cadetBiometricCard, /Enroll my face/);
  assert.match(cadetBiometricCard, /Face attendance: \{enrollmentStatus === 'ENROLLED'/);
  assert.match(cadetBiometricCard, /toLocaleDateString\('en-IN',\s*\{\s*timeZone:\s*'Asia\/Kolkata'\s*\}\)/);
  assert.match(cadetBiometricCard, /<FaceEnrollmentModal[\s\S]*?selfService/);
});

test('real scanner sends configured temporary frames only in explicit local mode and keeps a manual fallback', () => {
  assert.match(circularScanner, /isLocalVolunteerUiEnabled\(/);
  assert.match(localReadiness, /flag === 'true'/);
  assert.match(circularScanner, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(circularScanner, /sessions\/\$\{session\.id\}\/scan/);
  assert.match(circularScanner, /captured\.forEach\(\(frame, index\) => form\.append\('frames'/);
  assert.match(circularScanner, /Switch to Manual/);
  assert.match(circularScanner, /stopCameraStream\(\);\s*await releaseScannerLease\(\{ silent: true \}\);\s*const res = await safeApiFetch\(`\/api\/attendance\/sessions\/\$\{session\.id\}\/end`/);
  assert.match(circularScanner, /VITE_SCAN_CONFIRM_FRAMES/);
  assert.match(circularScanner, /majority confirmation across/);
  assert.match(circularScanner, /for \(let index = 0; index < scanFrameCount; index\+\+\)/);
  assert.match(circularScanner, /attendanceConfirmation\(lastMatched\.regimentalNumber, lastMatched\.fullName\)/);
  assert.match(circularScanner, /Face seen → present/);
  assert.match(circularScanner, /setScannerState\('READY_TO_SCAN'\)/);
});

test('disabled production enrollment state stays clear and does not promise recognition', () => {
  assert.match(enrollment, /Biometric Enrollment Unavailable/);
  assert.match(enrollment, /!localVolunteerUiEnabled/);
  assert.match(enrollment, /Local camera capture is disabled in this build/);
  assert.match(enrollment, /The backend cannot reach the local face service/);
  assert.match(enrollment, /localServiceReady = statusData\?\.localReadiness\?\.reason === 'READY'/);
});

test('homepage does not promise active biometric enrollment', () => {
  assert.doesNotMatch(joinNcc, /Complete face registration with an authorized Senior Cadet/);
  assert.match(joinNcc, /Biometric enrollment is currently unavailable pending security and model clearance\./);
  assert.match(joinNcc, /item\.step !== '03'/);
});

test('authorized directory can open the scoped Face Enrollment page', () => {
  assert.match(adminDirectory, /setEnrollCadetTarget\(u\)/);
  assert.match(adminDirectory, /Face enrollment status/);
  assert.match(adminDirectory, /Local face enrollment \/ consent status/);
  assert.match(adminDirectory, /FaceEnrollmentModal/);
  assert.match(adminDirectory, /cadetId=\{String\(enrollCadetTarget\.id\)\}/);
  assert.match(adminDirectory, /totalActiveCadets !== null \? totalActiveCadets : '—'/);
  assert.match(adminDirectory, /Count includes only CADET accounts with ACTIVE status/);
  assert.match(styles, /\.cadet-directory-scroll\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(styles, /\.cadet-directory-table\s*\{[^}]*min-width:\s*1080px/s);
  assert.match(styles, /\.cadet-directory-table th\s*\{[^}]*white-space:\s*normal/s);
  assert.match(styles, /nth-child\(2\) \{ width: 15%; \}/);
  assert.match(styles, /nth-child\(5\) \{ width: 8%; \}/);
  assert.match(styles, /@media \(max-width: 850px\)/);
});

test('scanner UI excludes fullscreen, manual lease-release, and simulation controls', () => {
  for (const removed of [
    'Full screen',
    'Release my scanner lease',
    'Release operator lease (ANO)',
    'LOCAL DEV SYNTHETIC FIXTURE PREVIEW (NOT REAL RECOGNITION)',
    'Simulation only:',
    'triggerLocalSimulationState',
  ]) assert.doesNotMatch(circularScanner, new RegExp(removed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(circularScanner, /setLastMatched\(\{[\s\S]*?Synthetic Demo Cadet[\s\S]*?setScannerState\('SUCCESS'\)/);
});

test('scanner lease releases automatically on end, close, manual switch, and pagehide', () => {
  assert.match(circularScanner, /lease lasts 5 minutes/);
  assert.match(circularScanner, /const endpoint = `\/api\/attendance\/sessions\/\$\{session\.id\}\/release-lock`/);
  assert.match(circularScanner, /const handleEndSession = async \(\) => \{[\s\S]*?await releaseScannerLease\(\{ silent: true \}\);[\s\S]*?\/end/);
  assert.match(circularScanner, /const closeScanner = async \(\) => \{[\s\S]*?await releaseScannerLease\(\{ silent: true \}\);[\s\S]*?onClose\(\)/);
  assert.match(circularScanner, /const switchToManual = async \(\) => \{[\s\S]*?await releaseScannerLease\(\{ silent: true \}\);[\s\S]*?setManualDrawerOpen\(true\)/);
  assert.match(circularScanner, /addEventListener\('pagehide', releaseOnPageHide\)/);
  assert.match(circularScanner, /keepalive: true/);
  assert.match(circularScanner, /body: JSON\.stringify\(\{\}\),\s*keepalive: true/);
});

test('scanner diagnostics contain local status chips and failure feedback appears once', () => {
  const diagnosticsStart = circularScanner.indexOf('showLocalDiagnostics && (');
  const diagnosticsEnd = circularScanner.indexOf('</section>', diagnosticsStart);
  const diagnostics = circularScanner.slice(diagnosticsStart, diagnosticsEnd);
  assert.ok(diagnosticsStart >= 0 && diagnosticsEnd > diagnosticsStart);
  assert.match(diagnostics, /data-testid="scanner-diagnostic-statuses"/);
  for (const label of ['Camera:', 'Biometric Provider:', 'Session:', 'Session gallery:', 'Local volunteer only:']) {
    assert.ok(diagnostics.includes(label), `${label} is inside Diagnostics`);
  }
  assert.match(circularScanner, /manualFeedback && !isScanFailure/);
  assert.match(circularScanner, /isScanFailure && manualFeedback && <div className="scanner-result-detail"/);
  assert.match(circularScanner, /!isScanResult && activeChallengePrompt/);
  assert.equal((circularScanner.match(/data-testid="scanner-result-detail"/g) || []).length, 1);
});

test('enrollment modal uses accessible design-system dialog and requires local opt-in', () => {
  assert.match(enrollment, /className="institutional-modal-card face-enrollment-dialog"/);
  assert.match(enrollment, /Biometric Enrollment Unavailable/);
  assert.match(enrollment, /Manual attendance remains available/);
  assert.match(enrollment, /role="dialog" aria-modal="true"/);
  assert.match(enrollment, /event\.target === event\.currentTarget/);
  assert.doesNotMatch(enrollment, /ScanFace|face-scanner/);
});

test('account security keeps stacked full-width password fields and existing session/password APIs', () => {
  assert.equal((accountSecurity.match(/<PasswordField label=/g) || []).length, 3);
  assert.match(accountSecurity, /security-password-form/);
  assert.match(accountSecurity, /minLength=\{12\} maxLength=\{72\}/);
  assert.match(accountSecurity, /Passwords do not match/);
  assert.match(accountSecurity, /security-password-rules/);
  assert.match(accountSecurity, /\/api\/auth\/sessions/);
  assert.match(accountSecurity, /\/api\/auth\/sessions\/revoke-all/);
  assert.match(accountSecurity, /\/api\/auth\/password\/change/);
  assert.match(styles, /\.security-password-control input\s*\{[^}]*width:\s*100%/s);
  assert.match(styles, /\.security-change-password-button\s*\{[^}]*width:\s*100%/s);
});
