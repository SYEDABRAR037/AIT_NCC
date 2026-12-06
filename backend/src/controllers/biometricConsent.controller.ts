import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { getAuthorizedCadetIds } from './attendance.controller';
import { getLocalFaceReadiness } from '../services/localFaceService.client';
import { configuredEnrollmentSampleCount } from '../services/biometricEnrollmentCapture.service';
import {
  BiometricPolicyError,
  computePolicyTextHash,
  validateSubjectConsentGrantInput,
} from '../services/biometricConsentPolicy.service';

export const BIOMETRIC_CONSENT_POLICY_VERSION = '2026.12.v1';
export const BIOMETRIC_CONSENT_POLICY_TEXT =
  'AIT NCC Optional Biometric Attendance Notice (v2026.12.v1): Facial verification is strictly optional for 1:1 attendance verification during authorized NCC parades and training sessions. Unencrypted raw facial photos are not retained for recognition; protected biometric templates are used solely after approved provider clearance and institutional authorization. You may withdraw consent and delete any stored enrollment at any time without affecting registration, login, or manual attendance.';
export const BIOMETRIC_CONSENT_POLICY_HASH = computePolicyTextHash(BIOMETRIC_CONSENT_POLICY_TEXT);

const ENROLLMENT_STATUS_VALUES = ['NOT_ENROLLED', 'PENDING', 'ENROLLED', 'REVOKED', 'FAILED'] as const;

export const getBiometricPolicyNotice = async (_req: AuthRequest, res: Response): Promise<void> => {
  const localReadiness = await getLocalFaceReadiness();
  res.json({
    success: true,
    providerCleared: false,
    biometricEnabled: false,
    localReadiness,
    purpose: 'ATTENDANCE_1_TO_1',
    policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION,
    policyText: BIOMETRIC_CONSENT_POLICY_TEXT,
    policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
    manualAlternativeAvailable: true,
  });
};

export const recordBiometricConsent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }

    const targetCadetId = String(req.body?.subjectCadetId || req.user.id).trim();
    const providerType = (String(req.body?.providerType || 'SUBJECT').trim().toUpperCase() === 'GUARDIAN'
      ? 'GUARDIAN'
      : 'SUBJECT') as 'SUBJECT' | 'GUARDIAN';
    const purpose = 'ATTENDANCE_1_TO_1' as const;
    const policyVersion = String(req.body?.policyVersion || BIOMETRIC_CONSENT_POLICY_VERSION).trim();
    const policyTextHash = String(req.body?.policyTextHash || '').trim();

    if (req.user.role !== 'CADET' || targetCadetId !== req.user.id) {
      res.status(403).json({
        success: false,
        code: 'BIOMETRIC_SUBJECT_MISMATCH',
        message: 'Staff cannot grant biometric consent on behalf of a cadet.',
      });
      return;
    }

    if (policyVersion !== BIOMETRIC_CONSENT_POLICY_VERSION) {
      res.status(400).json({
        success: false,
        code: 'BIOMETRIC_POLICY_VERSION_MISMATCH',
        message: 'Consent must reference the active published policy version.',
      });
      return;
    }

    const created = await prisma.$transaction(
      async (tx) => {
        const existingActive = await tx.biometricConsent.findFirst({
          where: { subjectCadetId: targetCadetId, purpose, revokedAt: null },
          orderBy: { consentedAt: 'desc' },
        });

        validateSubjectConsentGrantInput({
          authenticatedUserId: req.user!.id,
          targetSubjectCadetId: targetCadetId,
          providerType,
          purpose,
          policyVersion,
          policyTextHash,
          expectedPolicyHash: BIOMETRIC_CONSENT_POLICY_HASH,
          existingActiveGrant: existingActive
            ? {
                grantId: existingActive.id,
                subjectCadetId: existingActive.subjectCadetId,
                purpose: 'ATTENDANCE_1_TO_1',
                providerType: existingActive.providerType as 'SUBJECT' | 'GUARDIAN',
                policyVersion: existingActive.policyVersion,
                policyTextHash: existingActive.policyTextHash,
                consentedAt: existingActive.consentedAt,
                revokedAt: existingActive.revokedAt,
                revokedByUserId: existingActive.revokedByUserId,
              }
            : null,
        });

        const consent = await tx.biometricConsent.create({
          data: {
            subjectCadetId: req.user!.id,
            purpose,
            providerType,
            policyVersion,
            policyTextHash,
          },
        });

        const enrollment = await tx.biometricEnrollment.upsert({
          where: { cadetId: req.user!.id },
          create: {
            cadetId: req.user!.id,
            consentGrantId: consent.id,
            status: 'PENDING',
          },
          update: {
            consentGrantId: consent.id,
            status: 'PENDING',
            revokedAt: null,
            failureReason: null,
          },
        });

        await tx.auditLog.create({
          data: {
            actorId: req.user!.id,
            actorName: req.user!.fullName,
            action: 'BIOMETRIC_CONSENT_GRANTED',
            targetType: 'BiometricConsent',
            targetId: consent.id,
            details: `Cadet granted subject consent under policy ${policyVersion} (provider cleared: false).`,
          },
        });

        return { consent, enrollment };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    res.status(201).json({
      success: true,
      message: 'Explicit biometric consent recorded. Face capture is available only in explicitly opted-in local volunteer mode; production remains disabled.',
      consent: {
        id: created.consent.id,
        purpose: created.consent.purpose,
        policyVersion: created.consent.policyVersion,
        consentedAt: created.consent.consentedAt,
      },
      enrollmentStatus: created.enrollment.status,
      providerCleared: false,
    });
  } catch (error: any) {
    if (error instanceof BiometricPolicyError) {
      res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
      return;
    }
    if (error?.code === 'P2002' || error?.code === 'P2034') {
      res.status(409).json({
        success: false,
        code: 'BIOMETRIC_ACTIVE_GRANT_ALREADY_EXISTS',
        message: 'An active biometric consent grant already exists for this cadet and purpose.',
      });
      return;
    }
    console.error('recordBiometricConsent error:', error);
    res.status(500).json({ success: false, message: 'Failed to record biometric consent.' });
  }
};

export const getBiometricEnrollmentStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }

    const requestedCadetId = req.query?.cadetId ? String(req.query.cadetId).trim() : req.user.id;
    if (requestedCadetId !== req.user.id) {
      if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
        res.status(403).json({ success: false, message: 'You may inspect only your own biometric enrollment status.' });
        return;
      }
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, requestedCadetId)) {
        res.status(403).json({ success: false, message: 'Cadet is outside your authorized scope.' });
        return;
      }
    }

    const [enrollment, latestConsent] = await Promise.all([
      prisma.biometricEnrollment.findUnique({
        where: { cadetId: requestedCadetId },
        select: {
          id: true,
          cadetId: true,
          consentGrantId: true,
          status: true,
          providerId: true,
          qualityScore: true,
          enrolledAt: true,
          revokedAt: true,
          failureReason: true,
          updatedAt: true,
        },
      }),
      prisma.biometricConsent.findFirst({
        where: { subjectCadetId: requestedCadetId, purpose: 'ATTENDANCE_1_TO_1' },
        orderBy: { consentedAt: 'desc' },
        select: {
          id: true,
          purpose: true,
          providerType: true,
          policyVersion: true,
          consentedAt: true,
          revokedAt: true,
          revocationReason: true,
        },
      }),
    ]);

    const rawStatus = enrollment?.status || 'NOT_ENROLLED';
    const enrollmentStatus = ENROLLMENT_STATUS_VALUES.includes(rawStatus as any) ? rawStatus : 'NOT_ENROLLED';
    const hasActiveConsent = Boolean(latestConsent && !latestConsent.revokedAt);
    const localReadiness = await getLocalFaceReadiness();

    res.json({
      success: true,
      cadetId: requestedCadetId,
      enrollmentSampleCount: configuredEnrollmentSampleCount(),
      biometricEnabled: false,
      providerCleared: false,
      localReadiness,
      enrollmentStatus,
      hasActiveConsent,
      consent: latestConsent,
      enrollment: enrollment
        ? {
            id: enrollment.id,
            status: enrollmentStatus,
            enrolledAt: enrollment.enrolledAt,
            revokedAt: enrollment.revokedAt,
            failureReason: enrollment.failureReason,
            updatedAt: enrollment.updatedAt,
          }
        : null,
      policy: {
        policyVersion: BIOMETRIC_CONSENT_POLICY_VERSION,
        policyText: BIOMETRIC_CONSENT_POLICY_TEXT,
        policyTextHash: BIOMETRIC_CONSENT_POLICY_HASH,
      },
    });
  } catch (error) {
    console.error('getBiometricEnrollmentStatus error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve biometric enrollment status.' });
  }
};

export const enrollBiometricWithProvider = async (req: AuthRequest, res: Response): Promise<void> => {
  // Routed behind denyUnclearedBiometricProvider; defense-in-depth fail closed here too.
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_PROVIDER_NOT_CLEARED',
    message: 'Biometric enrollment is unavailable until model/PAD and institutional approvals are complete.',
  });
};

export const withdrawBiometricConsentAndEnrollment = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
    const targetCadetId = String(req.body?.cadetId || req.query?.cadetId || req.user.id).trim();
    const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 300) : 'User requested withdrawal';

    if (targetCadetId !== req.user.id) {
      if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
        res.status(403).json({ success: false, message: 'You may revoke only your own biometric consent.' });
        return;
      }
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, targetCadetId)) {
        res.status(403).json({ success: false, message: 'Cadet is outside your authorized scope.' });
        return;
      }
    }

    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const revokedGrants = await tx.biometricConsent.updateMany({
        where: { subjectCadetId: targetCadetId, revokedAt: null },
        data: { revokedAt: now, revokedByUserId: req.user!.id, revocationReason: reason },
      });

      const existingEnrollment = await tx.biometricEnrollment.findUnique({ where: { cadetId: targetCadetId } });
      if (existingEnrollment) {
        await tx.biometricEnrollment.update({
          where: { cadetId: targetCadetId },
          data: {
            status: 'REVOKED',
            encryptedTemplate: null,
            revokedAt: now,
          },
        });
      }

      const deletedTemplates = await tx.biometricTemplate.deleteMany({ where: { cadetId: targetCadetId } });

      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'BIOMETRIC_CONSENT_AND_ENROLLMENT_REVOKED',
          targetType: 'User',
          targetId: targetCadetId,
          details: JSON.stringify({
            revokedConsentCount: revokedGrants.count,
            deletedLegacyTemplates: deletedTemplates.count,
            revokedAt: now.toISOString(),
            reason,
          }),
        },
      });

      return { revokedGrants: revokedGrants.count, deletedTemplates: deletedTemplates.count };
    });

    res.json({
      success: true,
      enrollmentStatus: 'REVOKED',
      revokedConsentCount: result.revokedGrants,
      deletedTemplates: result.deletedTemplates,
      message: 'Biometric consent withdrawn and enrollment removed. Manual attendance and ordinary sign-in remain unaffected.',
    });
  } catch (error) {
    console.error('withdrawBiometricConsentAndEnrollment error:', error);
    res.status(500).json({ success: false, message: 'Failed to withdraw biometric consent.' });
  }
};
