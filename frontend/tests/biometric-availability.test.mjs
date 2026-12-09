import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getAnoFinalApprovalGate } from '../src/utils/applicationReviewGate.mjs';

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
  assert.match(scanner, /Manual attendance roster/);
  assert.match(scanner, /Loading authorized manual attendance roster/);
  assert.doesNotMatch(scanner, /facial verification|face recognition|biometric attendance/i);
});

test('final ANO approval requires both current-cycle reviews and ANO_REVIEW status', () => {
  const senior = { stage: 'SENIOR_REVIEW', action: 'FORWARD', createdAt: '2026-12-01T00:00:00Z' };
  const platoon = { stage: 'PLATOON_SENIOR_REVIEW', action: 'FORWARD', createdAt: '2026-12-02T00:00:00Z' };

  const noReviews = getAnoFinalApprovalGate({ status: 'UNDER_REVIEW', applicationReviews: [] });
  assert.equal(noReviews.ready, false);
  assert.equal(noReviews.pendingStage, 'Senior review');

  const seniorOnly = getAnoFinalApprovalGate({ status: 'UNDER_REVIEW', applicationReviews: [senior] });
  assert.equal(seniorOnly.ready, false);
  assert.equal(seniorOnly.pendingStage, 'Platoon Senior review');

  const bothButWrongStatus = getAnoFinalApprovalGate({ status: 'UNDER_REVIEW', applicationReviews: [senior, platoon] });
  assert.equal(bothButWrongStatus.ready, false);
  assert.equal(bothButWrongStatus.pendingStage, 'ANO_REVIEW status (current status: UNDER_REVIEW)');

  const ready = getAnoFinalApprovalGate({ status: 'ANO_REVIEW', applicationReviews: [senior, platoon] });
  assert.equal(ready.ready, true);
  assert.equal(ready.pendingStage, null);

  const returnedCycle = getAnoFinalApprovalGate({
    status: 'UNDER_REVIEW',
    applicationReviews: [senior, platoon, { stage: 'ANO_REVIEW', action: 'RETURN', createdAt: '2026-12-03T00:00:00Z' }],
  });
  assert.equal(returnedCycle.ready, false);
  assert.equal(returnedCycle.pendingStage, 'Senior review');
});

test('queue card, dossier and final approval handler share the same approval gate', () => {
  const approvals = readFileSync(new URL('../src/components/shells/ApprovalCenterView.tsx', import.meta.url), 'utf8');
  assert.match(approvals, /getAnoFinalApprovalGate\(cadet\)/);
  assert.match(approvals, /if \(!approvalGate\.ready\)[\s\S]*Pending stage:/);
  assert.match(approvals, /disabled=\{processingCadetId === cadet\.id \|\| !anoApprovalGate\.ready\}/);
  assert.match(approvals, /disabled=\{processingCadetId === viewCadetDossier\.id \|\| !dossierApprovalGate\?\.ready\}/);
  assert.match(approvals, /Pending stage: \{anoApprovalGate\.pendingStage\}/);
  assert.match(approvals, /'Final Approval'/);
  assert.doesNotMatch(approvals, /Sanction & Commission \(ACTIVE\)/);
});

test('enrollment does not open camera or submit templates and explains technical provider readiness', () => {
  assert.doesNotMatch(enrollment, /navigator\.mediaDevices|getUserMedia|faceapi|loadFromUri|detectAllFaces|safeApiFetch|biometrics\/enroll|qualityScore/i);
  assert.match(enrollment, /Biometric Enrollment Unavailable/);
  assert.match(enrollment, /Security and model clearance are pending\./);
  assert.match(enrollment, /Camera access remains off/);
  assert.match(enrollment, /does not request camera permission, capture images or descriptors/);
  assert.match(enrollment, /does not request camera permission, capture images or descriptors,[\s\S]*or send or store biometric data/);
});

test('approval views never imply biometric readiness or require enrollment', () => {
  const approvals = readFileSync(new URL('../src/components/shells/ApprovalCenterView.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(approvals, /Face Not Registered|Biometrics Ready|qualityScore|registeredAt|biometricTemplate/);
  assert.equal((approvals.match(/BiometricAvailabilityNote \/>/g) || []).length, 2);
  assert.match(approvals, /Biometric enrollment and automated verification are currently unavailable\. Biometric enrollment is not required\. Manual attendance remains supported\./);
});

test('attendance shell advertises the manual roster and preserves the manual attendance component', () => {
  assert.match(adminDirectory, /name: 'Manual Attendance'/);
  assert.match(adminDirectory, /Squad Attendance<\/h2>/);
  assert.match(adminDirectory, /Platoon Attendance<\/h2>/);
  assert.match(adminDirectory, /OPEN MANUAL ROSTER/);
  assert.match(adminDirectory, /<ClipboardCheck size=\{14\}/);
  assert.match(adminDirectory, /Loading manual attendance roster/);
  assert.doesNotMatch(adminDirectory, /Attendance Scanner|Squad Attendance &amp; Biometrics|Platoon Attendance & Biometrics|LIVE FACE SCANNER|OPEN FACIAL SCANNER|verify facial biometrics/);
  assert.match(scanner, /sessions\/\$\{session\.id\}\/mark/);
  assert.match(scanner, /sessions\/\$\{session\.id\}\/end/);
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
  assert.match(styles, /\.cadet-directory-table\s*\{[^}]*min-width:\s*1120px/s);
  assert.match(styles, /\.cadet-directory-table th\s*\{[^}]*white-space:\s*normal/s);
  const widths = [...styles.matchAll(/\.cadet-directory-table th:nth-child\(\d+\) \{ width: (\d+%); \}/g)]
    .map((match) => Number.parseInt(match[1], 10));
  assert.deepEqual(widths, [19, 15, 13, 8, 18, 27]);
  assert.equal(widths.reduce((total, width) => total + width, 0), 100);
  assert.match(styles, /@media \(max-width: 1100px\)/);
});

test('admin directory has exactly six columns and no mentor or role selector', () => {
  const table = adminDirectory.match(/<table className="cadet-directory-table"[\s\S]*?<\/table>/)?.[0];
  assert.ok(table, 'admin directory table is present');
  const headings = [...table.matchAll(/<th[^>]*>([^<]+)<\/th>/g)].map((match) => match[1].trim());
  assert.equal(headings.length, 6);
  assert.deepEqual(headings, [
    'Cadet / Officer',
    'Regimental No',
    'Wing / Platoon',
    'NCC Rank',
    'Status',
    'Admin Actions',
  ]);
  assert.match(table, /<td colSpan=\{6\}/);
  assert.doesNotMatch(table, /Senior Mentor|mentorAssignment|type: 'senior'/i);
  assert.doesNotMatch(table, /data-label="Role"|type: 'role'|type === 'role'|value="(?:CADET|SENIOR|PLATOON_SENIOR|ADMIN_ANO)"/);
  assert.doesNotMatch(adminDirectory, /handleAssignSenior|type === 'senior'|handleUpdateRole|type === 'role'/);
});

test('status labels stay readable while option values retain backend enums and lifecycle rules', () => {
  const table = adminDirectory.match(/<table className="cadet-directory-table"[\s\S]*?<\/table>/)?.[0] || '';
  const statusSelect = table.match(/<select\s+className="admin-directory-status-select"[\s\S]*?<\/select>/)?.[0];
  assert.ok(statusSelect, 'status select is present');
  for (const [value, label] of [
    ['UNDER_REVIEW', 'Under review'],
    ['APPROVED', 'Approved'],
    ['ACTIVE', 'Active'],
    ['HOLD', 'On hold'],
    ['REJECTED', 'Rejected'],
    ['INACTIVE', 'Inactive — use lifecycle action'],
    ['PASSED_OUT', 'Passed out — use lifecycle action'],
  ]) {
    assert.match(statusSelect, new RegExp(`<option value="${value}"[^>]*>${label}<\\/option>`));
  }
  assert.match(statusSelect, /value=\{pendingAction[^\n]+: u\.status\}/);
  assert.match(statusSelect, /disabled=\{u\.role === 'CADET' && \['INACTIVE', 'PASSED_OUT'\]\.includes\(u\.status\)\}/);
  assert.match(statusSelect, /disabled=\{u\.role === 'CADET'\}/);
});

test('admin directory action controls remain wired and use a responsive action grid', () => {
  const table = adminDirectory.match(/<table className="cadet-directory-table"[\s\S]*?<\/table>/)?.[0] || '';
  assert.match(table, /className="admin-directory-actions"/);
  assert.match(table, /setSelectedCadetForProfile\(u\)/);
  assert.match(table, /handleUpdateStatus\(u\.id, 'APPROVED'\)/);
  assert.match(table, /action: 'REACTIVATE'/);
  assert.match(table, /action: 'DEACTIVATE'/);
  assert.match(table, /setRankTarget\(u\)/);
  assert.match(table, /Enrollment unavailable/);
  assert.match(styles, /\.admin-directory-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/s);
  assert.match(styles, /\.admin-directory-action--danger/);
  assert.match(styles, /\.admin-directory-biometric-status\s*\{\s*grid-column:\s*1 \/ -1;/);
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
