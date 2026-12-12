import { Router } from 'express';
import multer from 'multer';
import {
  createAttendanceSession,
  previewAttendanceEligibility,
  getAttendanceSessions,
  getSessionAttendance,
  markAttendance,
  getMyAttendanceHistory,
  getAttendanceSummary,
  bulkImportAttendance,
  issueVerificationChallenge,
  verifyFaceAttendance,
  endAttendanceSession,
  getSessionAbsentList,
  getSessionNotificationsLedger,
  enrollBiometricTemplate,
  revokeBiometricConsent,
  getBiometricEnrollmentRoster,
  getEligibleBiometrics,
  getSessionEligibleCadets,
  getSessionLiveStats,
  setAttendanceSessionPaused,
} from '../controllers/attendance.controller';
import { enrollVolunteerFace, scanVolunteerFaceAttendance } from '../controllers/biometricVolunteer.controller';
import { verifyOneToOneAttendance } from '../controllers/biometricOneToOne.controller';
import { identifyAndMarkAttendance } from '../controllers/biometricRosterIdentification.controller';
import {
  correctAttendanceRecord,
  getAttendanceHistory,
  getSessionFullReport,
  heartbeatAttendanceScanner,
  pauseAttendanceScanner,
  resumeAttendanceScanner,
  startAttendanceScanner,
} from '../controllers/attendanceLifecycle.controller';
import { authenticateToken, requireRole } from '../middleware/auth.middleware';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';

const router = Router();
const biometricFrames = multer({ storage: multer.memoryStorage(), limits: { files: 5, fileSize: 2 * 1024 * 1024 } }).array('frames', 5);
const oneToOneBiometricFrames = multer({ storage: multer.memoryStorage(), limits: { files: 3, fileSize: 2 * 1024 * 1024 } }).array('frames', 3);
const rosterBiometricFrames = multer({ storage: multer.memoryStorage(), limits: { files: 3, fileSize: 2 * 1024 * 1024 } }).array('frames', 3);
const scannerOperatorRoles = ['PLATOON_SENIOR', 'SENIOR'] as const;

router.use(authenticateToken);

// Bulk import from Google Sheets / CSV
router.post(
  '/bulk-import',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  bulkImportAttendance
);

// Consent may be revoked by the cadet or by an authorized scoped officer.
router.delete('/biometrics/:cadetId', requireRole(['CADET', 'PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']), revokeBiometricConsent);

// Session creation: Platoon Senior, Senior, and Admin/ANO (Phase 7 Parity)
router.post(
  '/sessions/eligibility-preview',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  previewAttendanceEligibility
);

router.post(
  '/sessions',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  createAttendanceSession
);

router.patch(
  '/sessions/:sessionId/state',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  setAttendanceSessionPaused
);

router.post('/sessions/:sessionId/start', requireRole([...scannerOperatorRoles]), startAttendanceScanner);
router.post('/sessions/:sessionId/heartbeat', requireRole([...scannerOperatorRoles]), heartbeatAttendanceScanner);
router.post('/sessions/:sessionId/pause', requireRole([...scannerOperatorRoles]), pauseAttendanceScanner);
router.post('/sessions/:sessionId/resume', requireRole([...scannerOperatorRoles]), resumeAttendanceScanner);
router.post(
  '/sessions/:sessionId/scan',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  biometricFrames,
  scanVolunteerFaceAttendance,
);
router.post(
  '/sessions/:sessionId/verify-1-to-1',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  oneToOneBiometricFrames,
  verifyOneToOneAttendance,
);
router.post(
  '/sessions/:sessionId/identify-and-mark',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  rosterBiometricFrames,
  identifyAndMarkAttendance,
);
router.post(
  '/biometrics/volunteer/enroll',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricFrames,
  enrollVolunteerFace,
);
router.get('/sessions/:sessionId/report', requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']), getSessionFullReport);
router.post('/sessions/:sessionId/correct', requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']), correctAttendanceRecord);

router.get(
  '/sessions',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceSessions
);

router.get(
  '/history',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceHistory
);

router.get(
  '/sessions/:sessionId',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionAttendance
);

// Issue single-use verification challenge token (required before face verification)
router.get(
  '/sessions/:sessionId/verification-challenge',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  issueVerificationChallenge
);

// Backward-compatible verification path; it remains fail-closed outside the
// approved local volunteer runtime.
router.post(
  '/sessions/:sessionId/verify',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  verifyFaceAttendance
);

// Live Face Verification (Platoon Senior and Senior only)
router.post(
  '/sessions/:sessionId/verify-face',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  verifyFaceAttendance
);

// Pre-load Eligible Biometrics for fast local verification (Platoon Senior and Senior only)
router.get(
  '/sessions/:sessionId/eligible-biometrics',
  requireRole([...scannerOperatorRoles]),
  denyUnclearedBiometricProvider,
  getEligibleBiometrics
);

// Authorized, non-biometric roster for manual attendance fallback.
router.get(
  '/sessions/:sessionId/eligible-cadets',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionEligibleCadets
);

// Real-Time Live Counter Stats — Expected / Present / Remaining (DB authoritative)
router.get(
  '/sessions/:sessionId/live-stats',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionLiveStats
);

// End Attendance Session (Platoon Senior, Senior & ANO)
router.post(
  '/sessions/:sessionId/end',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  endAttendanceSession
);

// Get Absent List for a session
router.get(
  '/sessions/:sessionId/absent-list',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionAbsentList
);

// Get Notification Audit Ledger for a session
router.get(
  '/sessions/:sessionId/notifications',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  getSessionNotificationsLedger
);

// The controller returns an enrollment-specific disabled response before the generic provider gate.
router.post(
  '/biometrics/enroll',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  enrollBiometricTemplate,
  denyUnclearedBiometricProvider
);

router.get(
  '/biometrics/roster',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  getBiometricEnrollmentRoster
);

// Manual mark attendance fallback (Platoon Senior, Senior, Admin, Drill Instructor)
router.patch(
  '/sessions/:sessionId/mark',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  markAttendance
);

// Cadet views own history
router.get(
  '/my',
  requireRole(['CADET', 'SENIOR', 'PLATOON_SENIOR', 'ADMIN_ANO']),
  getMyAttendanceHistory
);

// Platoon / Senior / Admin / DI attendance summary
router.get(
  '/summary',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceSummary
);

export default router;
