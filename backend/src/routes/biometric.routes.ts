import { Router } from 'express';
import multer from 'multer';
import { authenticateToken, requireRole } from '../middleware/auth.middleware';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';
import { enrollCadetFaceSelf } from '../controllers/biometricVolunteer.controller';
import { getSFaceEnrollmentReadiness } from '../controllers/biometricEnrollmentReadiness.controller';
import {
  getBiometricEnrollmentStatus,
  getBiometricPolicyNotice,
  recordBiometricConsent,
  withdrawBiometricConsentAndEnrollment,
} from '../controllers/biometricConsent.controller';

const router = Router();
const selfEnrollmentFrames = multer({
  storage: multer.memoryStorage(),
  limits: { files: 5, fileSize: 2 * 1024 * 1024, fields: 0, parts: 5 },
}).array('frames', 5);

router.use(authenticateToken);

router.get('/policy', getBiometricPolicyNotice);
router.post('/consent', recordBiometricConsent);
router.get('/status', getBiometricEnrollmentStatus);
router.get('/enrollment/readiness', requireRole(['SENIOR', 'PLATOON_SENIOR', 'ADMIN_ANO']), getSFaceEnrollmentReadiness);
// The authenticated cadet's ID is derived from req.user by the controller.
// Clearance is checked before multipart parsing to avoid buffering blocked uploads.
router.post('/enroll', denyUnclearedBiometricProvider, selfEnrollmentFrames, enrollCadetFaceSelf);
router.delete('/enrollment', withdrawBiometricConsentAndEnrollment);

export default router;
