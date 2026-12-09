import { Router } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import { denyUnclearedBiometricProvider } from '../middleware/biometricProviderClearance';
import {
  enrollBiometricWithProvider,
  getBiometricEnrollmentStatus,
  getBiometricPolicyNotice,
  recordBiometricConsent,
  withdrawBiometricConsentAndEnrollment,
} from '../controllers/biometricConsent.controller';

const router = Router();

router.use(authenticateToken);

router.get('/policy', getBiometricPolicyNotice);
router.post('/consent', recordBiometricConsent);
router.get('/status', getBiometricEnrollmentStatus);
router.post('/enroll', denyUnclearedBiometricProvider, enrollBiometricWithProvider);
router.delete('/enrollment', withdrawBiometricConsentAndEnrollment);

export default router;
