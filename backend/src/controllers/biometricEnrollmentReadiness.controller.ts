import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { getAuthorizedCadetIds } from './attendance.controller';
import { loadBiometricKeyring } from '../services/biometricCrypto.service';
import { BIOMETRIC_1_TO_N_POLICY_PUBLISHED } from '../services/biometricConsentPolicy.service';
import { isBiometricInferenceRuntimeEnabled, isLocalSFaceServiceReady } from '../services/localFaceService.client';
import { buildSFaceReadinessCadetWhere, evaluateSFaceEnrollmentStatus } from '../services/biometricEnrollmentReadiness.service';

const allowedRoles = new Set(['SENIOR', 'PLATOON_SENIOR', 'ADMIN_ANO']);

/** Read-only role-scoped status. No descriptor, ciphertext, score, photo, or consent payload leaves the server. */
export async function getSFaceEnrollmentReadiness(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user || !allowedRoles.has(req.user.role)) {
    res.status(403).json({ success: false, code: 'BIOMETRIC_STATUS_FORBIDDEN' });
    return;
  }
  try {
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    const cadets = await prisma.user.findMany({
      where: buildSFaceReadinessCadetWhere(authorizedIds),
      select: { id: true, fullName: true, regimentalNumber: true, platoonName: true },
      orderBy: { fullName: 'asc' },
    });
    const ids = cadets.map((cadet) => cadet.id);
    const [enrollments, consents] = ids.length ? await Promise.all([
      prisma.biometricEnrollment.findMany({
        where: { cadetId: { in: ids } },
        select: { id: true, cadetId: true, consentGrantId: true, status: true, encryptedTemplate: true, providerId: true, enrolledAt: true, revokedAt: true },
      }),
      prisma.biometricConsent.findMany({
        where: { subjectCadetId: { in: ids }, purpose: 'ATTENDANCE_1_TO_N' },
        select: { id: true, subjectCadetId: true, purpose: true, providerType: true, policyVersion: true, policyTextHash: true, consentedAt: true, revokedAt: true },
        orderBy: [{ consentedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]) : [[], []];
    const enrollmentByCadet = new Map(enrollments.map((row) => [row.cadetId, row]));
    const latestConsentByCadet = new Map<string, (typeof consents)[number]>();
    for (const consent of consents) if (!latestConsentByCadet.has(consent.subjectCadetId)) latestConsentByCadet.set(consent.subjectCadetId, consent);
    let keyring = null;
    try { keyring = loadBiometricKeyring(); } catch { /* inability to validate ciphertext fails closed per record */ }
    const providerCleared = isBiometricInferenceRuntimeEnabled()
      && BIOMETRIC_1_TO_N_POLICY_PUBLISHED && await isLocalSFaceServiceReady();
    res.json({
      success: true,
      providerCleared,
      cadets: cadets.map((cadet) => ({
        id: cadet.id,
        fullName: cadet.fullName,
        regimentalNumber: cadet.regimentalNumber,
        platoonName: cadet.platoonName,
        status: evaluateSFaceEnrollmentStatus({
          cadetId: cadet.id,
          enrollment: enrollmentByCadet.get(cadet.id) || null,
          latestConsent: latestConsentByCadet.get(cadet.id) || null,
          keyring,
          providerCleared,
        }),
      })),
    });
  } catch {
    res.status(503).json({ success: false, code: 'ENROLLMENT_STATUS_UNAVAILABLE' });
  }
}
