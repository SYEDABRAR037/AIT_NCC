import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scanner = readFileSync(new URL('../src/components/attendance/FaceAttendanceModal.tsx', import.meta.url), 'utf8');
const enrollment = readFileSync(new URL('../src/components/attendance/FaceEnrollmentModal.tsx', import.meta.url), 'utf8');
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

test('enrollment does not open camera or submit templates and explains technical provider readiness', () => {
  assert.doesNotMatch(enrollment, /navigator\.mediaDevices|getUserMedia|faceapi|loadFromUri|detectAllFaces|safeApiFetch|biometrics\/enroll|qualityScore/i);
  assert.match(enrollment, /Biometric Enrollment Unavailable/);
  assert.match(enrollment, /Security and model clearance are pending\./);
  assert.match(enrollment, /Camera access remains off/);
  assert.match(enrollment, /does not request camera permission, capture images or descriptors/);
  assert.match(enrollment, /does not request camera permission, capture images or descriptors,[\s\S]*or send or store biometric data/);
});

test('homepage does not promise active biometric enrollment', () => {
  assert.doesNotMatch(joinNcc, /Complete face registration with an authorized Senior Cadet/);
  assert.match(joinNcc, /Biometric enrollment is currently unavailable pending security and model clearance\./);
  assert.match(joinNcc, /item\.step !== '03'/);
});

test('admin directory exposes enrollment availability details without an active enrollment action', () => {
  assert.doesNotMatch(adminDirectory, /<span>Enroll Face<\/span>|Enroll or Re-enroll Biometric Face/);
  assert.match(adminDirectory, /Enrollment unavailable/);
  assert.match(adminDirectory, /Why unavailable\?/);
  assert.match(adminDirectory, /totalActiveCadets !== null \? totalActiveCadets : '—'/);
  assert.match(adminDirectory, /Count includes only CADET accounts with ACTIVE status/);
  assert.match(styles, /\.cadet-directory-scroll\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(styles, /\.cadet-directory-table\s*\{[^}]*min-width:\s*1080px/s);
  assert.match(styles, /\.cadet-directory-table th\s*\{[^}]*white-space:\s*normal/s);
  assert.match(styles, /nth-child\(2\) \{ width: 15%; \}/);
  assert.match(styles, /nth-child\(5\) \{ width: 8%; \}/);
  assert.match(styles, /@media \(max-width: 850px\)/);
});

test('unavailable enrollment modal uses accessible design-system dialog and stays camera-free', () => {
  assert.match(enrollment, /className="institutional-modal-card face-enrollment-dialog"/);
  assert.match(enrollment, /Biometric Enrollment Unavailable/);
  assert.match(enrollment, /Security and model clearance are pending/);
  assert.match(enrollment, /Camera access remains off/);
  assert.match(enrollment, /Manual attendance remains available/);
  assert.match(enrollment, /event\.key === 'Escape'/);
  assert.doesNotMatch(enrollment, /ScanFace|face-scanner|navigator\.mediaDevices|getUserMedia|safeApiFetch/i);
  assert.doesNotMatch(enrollment, /cadet\.fullName|cadet\.regimentalNumber/);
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
