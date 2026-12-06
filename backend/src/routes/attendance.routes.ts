import { Router } from 'express';
import multer from 'multer';
import { analyzeVolunteerEnrollmentSample, enrollVolunteerFace, scanVolunteerFaceAttendance, startVolunteerActiveLiveness, observeVolunteerActiveLiveness } from '../controllers/biometricVolunteer.controller';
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
import {
  correctAttendanceRecord,
  getAttendanceDashboardOverview,
  getAttendanceHistory,
  getSessionAttendanceRecords,
  getSessionFullReport,
  heartbeatAttendanceScanner,
  pauseAttendanceScanner,
  releaseAttendanceScannerLease,
  refreshAttendanceScannerGallery,
  recoverSessionNotifications,
  resumeAttendanceScanner,
  startAttendanceScanner,
} from '../controllers/attendanceLifecycle.controller';
import { authenticateToken, requireRole } from '../middleware/auth.middleware';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';

const router = Router();
const biometricFrames = multer({ storage: multer.memoryStorage(), limits: { files: 5, fileSize: 2 * 1024 * 1024 } }).array('frames', 5);
const biometricSample = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 2 * 1024 * 1024 } }).single('frame');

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
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  previewAttendanceEligibility
);

router.post(
  '/sessions',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  createAttendanceSession
);

router.patch(
  '/sessions/:sessionId/state',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  setAttendanceSessionPaused
);

router.get(
  '/dashboard-stats',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceDashboardOverview
);

router.get(
  '/history',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceHistory
);

router.post(
  '/sessions/:sessionId/start',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  startAttendanceScanner
);

router.post(
  '/sessions/:sessionId/gallery/refresh',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  refreshAttendanceScannerGallery,
);

router.post(
  '/sessions/:sessionId/heartbeat',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  heartbeatAttendanceScanner
);

router.post(
  '/sessions/:sessionId/release-lock',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  releaseAttendanceScannerLease,
);

router.post(
  '/sessions/:sessionId/pause',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  pauseAttendanceScanner
);

router.post(
  '/sessions/:sessionId/resume',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  resumeAttendanceScanner
);

router.post(
  '/sessions/:sessionId/verify',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  denyUnclearedBiometricProvider,
  verifyFaceAttendance
);

// Explicitly local-volunteer-only real-model scanning; middleware remains
// fail-closed on test, staging and production runtimes.
router.post(
  '/sessions/:sessionId/active-liveness/start',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricSample,
  startVolunteerActiveLiveness,
);

router.post(
  '/sessions/:sessionId/active-liveness/:challengeId/frame',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricSample,
  observeVolunteerActiveLiveness,
);

router.post(
  '/sessions/:sessionId/scan',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricFrames,
  scanVolunteerFaceAttendance
);

router.get(
  '/sessions/:sessionId/report',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionFullReport
);

router.get(
  '/sessions/:sessionId/records',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionAttendanceRecords
);

router.post(
  '/sessions/:sessionId/correct',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  correctAttendanceRecord
);

router.get(
  '/sessions',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getAttendanceSessions
);

router.get(
  '/sessions/:sessionId',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  getSessionAttendance
);

// Issue single-use verification challenge token (required before face verification)
router.get(
  '/sessions/:sessionId/verification-challenge',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  denyUnclearedBiometricProvider,
  issueVerificationChallenge
);

// Live Face Verification (Platoon Senior, Senior, Admin/ANO, and Drill Instructor)
router.post(
  '/sessions/:sessionId/verify-face',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
  denyUnclearedBiometricProvider,
  verifyFaceAttendance
);

// Pre-load Eligible Biometrics for fast local verification (Platoon Senior, Senior, Admin/ANO, Drill Instructor)
router.get(
  '/sessions/:sessionId/eligible-biometrics',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR']),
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

router.post(
  '/sessions/:sessionId/notifications/recover',
  requireRole(['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  recoverSessionNotifications
);

// Biometric Enrollment (Store 128-d face descriptors)
router.post(
  '/biometrics/enroll/analyze-sample',
  requireRole(['CADET', 'PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricSample,
  analyzeVolunteerEnrollmentSample
);

router.post(
  '/biometrics/enroll',
  requireRole(['CADET', 'PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO']),
  denyUnclearedBiometricProvider,
  biometricFrames,
  enrollVolunteerFace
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
