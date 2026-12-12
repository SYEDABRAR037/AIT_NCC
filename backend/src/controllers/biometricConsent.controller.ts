import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { getAuthorizedCadetIds } from './attendance.controller';
import { lockBiometricSubjectLifecycle } from '../services/biometricLifecycleLock.service';
import { isBiometricInferenceRuntimeEnabled, isLocalBiometricVolunteerEnabled, isLocalFaceServiceReady, isLocalSFaceServiceReady } from '../services/localFaceService.client';
import {
  BIOMETRIC_1_TO_N_POLICY_HASH,
  BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
  BIOMETRIC_1_TO_N_POLICY_TEXT,
  BIOMETRIC_1_TO_N_POLICY_VERSION,
  BIOMETRIC_CONSENT_POLICY_HASH,
  BIOMETRIC_CONSENT_POLICY_TEXT,
  BIOMETRIC_CONSENT_POLICY_VERSION,
  BiometricPolicyError,
  validateSubjectConsentGrantInput,
} from '../services/biometricConsentPolicy.service';

export { BIOMETRIC_1_TO_N_POLICY_HASH, BIOMETRIC_1_TO_N_POLICY_PUBLISHED, BIOMETRIC_1_TO_N_POLICY_TEXT, BIOMETRIC_1_TO_N_POLICY_VERSION,
  BIOMETRIC_CONSENT_POLICY_HASH, BIOMETRIC_CONSENT_POLICY_TEXT, BIOMETRIC_CONSENT_POLICY_VERSION };

const ENROLLMENT_STATUS_VALUES = ['NOT_ENROLLED', 'PENDING', 'ENROLLED', 'REVOKED', 'FAILED'] as const;

export const getBiometricPolicyNotice = async (_req: AuthRequest, res: Response): Promise<void> => {
  const requestedPurpose = String(_req.query?.purpose || 'ATTENDANCE_1_TO_1');
  const oneToN = requestedPurpose === 'ATTENDANCE_1_TO_N';
  if (!oneToN && requestedPurpose !== 'ATTENDANCE_1_TO_1') { res.status(400).json({ success: false, code: 'BIOMETRIC_PURPOSE_INVALID' }); return; }
  const runtimeReady = (oneToN ? isBiometricInferenceRuntimeEnabled() : isLocalBiometricVolunteerEnabled())
    && (!oneToN || BIOMETRIC_1_TO_N_POLICY_PUBLISHED)
    && await (oneToN ? isLocalSFaceServiceReady() : isLocalFaceServiceReady());
  res.json({
    success: true,
    providerCleared: runtimeReady,
    biometricEnabled: runtimeReady,
    purpose: oneToN ? 'ATTENDANCE_1_TO_N' : 'ATTENDANCE_1_TO_1',
    policyVersion: oneToN ? BIOMETRIC_1_TO_N_POLICY_VERSION : BIOMETRIC_CONSENT_POLICY_VERSION,
    policyText: oneToN ? BIOMETRIC_1_TO_N_POLICY_TEXT : BIOMETRIC_CONSENT_POLICY_TEXT,
    policyTextHash: oneToN ? BIOMETRIC_1_TO_N_POLICY_HASH : BIOMETRIC_CONSENT_POLICY_HASH,
    consentAvailable: !oneToN || BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
    unavailableReason: oneToN && !BIOMETRIC_1_TO_N_POLICY_PUBLISHED ? 'PRIVACY_POLICY_INCOMPLETE' : null,
    manualAlternativeAvailable: true,
  });
};

export const recordBiometricConsent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }

    if (req.body?.subjectCadetId !== undefined) {
      res.status(400).json({ success: false, code: 'SUBJECT_ID_NOT_ACCEPTED', message: 'Consent is bound to the authenticated cadet account.' }); return;
    }
    const targetCadetId = req.user.id;
    const providerType = (String(req.body?.providerType || 'SUBJECT').trim().toUpperCase() === 'GUARDIAN'
      ? 'GUARDIAN'
      : 'SUBJECT') as 'SUBJECT' | 'GUARDIAN';
    const purpose = String(req.body?.purpose || 'ATTENDANCE_1_TO_1');
    if (purpose !== 'ATTENDANCE_1_TO_1' && purpose !== 'ATTENDANCE_1_TO_N') { res.status(400).json({ success: false, code: 'BIOMETRIC_PURPOSE_INVALID' }); return; }
    if (purpose === 'ATTENDANCE_1_TO_N' && !BIOMETRIC_1_TO_N_POLICY_PUBLISHED) {
      res.status(503).json({ success: false, code: 'BIOMETRIC_POLICY_INCOMPLETE', message: 'Roster-identification consent is unavailable until retention, controller/contact, publication date, and deletion details are approved and published. Manual attendance remains available.' }); return;
    }
    const activePolicyVersion = purpose === 'ATTENDANCE_1_TO_N' ? BIOMETRIC_1_TO_N_POLICY_VERSION : BIOMETRIC_CONSENT_POLICY_VERSION;
    const activePolicyHash = purpose === 'ATTENDANCE_1_TO_N' ? BIOMETRIC_1_TO_N_POLICY_HASH : BIOMETRIC_CONSENT_POLICY_HASH;
    const policyVersion = String(req.body?.policyVersion || activePolicyVersion).trim();
    const policyTextHash = String(req.body?.policyTextHash || '').trim();

    if (req.user.role !== 'CADET' || targetCadetId !== req.user.id) {
      res.status(403).json({
        success: false,
        code: 'BIOMETRIC_SUBJECT_MISMATCH',
        message: 'Staff cannot grant biometric consent on behalf of a cadet.',
      });
      return;
    }

    if (policyVersion !== activePolicyVersion) {
      res.status(400).json({
        success: false,
        code: 'BIOMETRIC_POLICY_VERSION_MISMATCH',
        message: 'Consent must reference the active published policy version.',
      });
      return;
    }

    const created = await prisma.$transaction(
      async (tx) => {
        if (!(await lockBiometricSubjectLifecycle(tx, targetCadetId))) {
          throw new BiometricPolicyError('BIOMETRIC_SUBJECT_NOT_FOUND', 'Cadet account was not found.', 404);
        }
        const existingActive = await tx.biometricConsent.findFirst({
          where: { subjectCadetId: targetCadetId, purpose, revokedAt: null },
          orderBy: { consentedAt: 'desc' },
        });

        const existingEnrollment = await tx.biometricEnrollment.findUnique({
          where: { cadetId: targetCadetId },
          select: { status: true, revokedAt: true },
        });
        if (existingEnrollment?.status === 'ENROLLED' && !existingEnrollment.revokedAt) {
          throw new BiometricPolicyError(
            'BIOMETRIC_ACTIVE_ENROLLMENT_REQUIRES_WITHDRAWAL',
            'Withdraw the existing active enrollment before granting a new consent for re-enrollment.',
            409,
          );
        }

        validateSubjectConsentGrantInput({
          authenticatedUserId: req.user!.id,
          targetSubjectCadetId: targetCadetId,
          providerType,
          purpose,
          policyVersion,
          policyTextHash,
          expectedPolicyHash: activePolicyHash,
          existingActiveGrant: existingActive
            ? {
                grantId: existingActive.id,
                subjectCadetId: existingActive.subjectCadetId,
                purpose: purpose as 'ATTENDANCE_1_TO_1' | 'ATTENDANCE_1_TO_N',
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
      message: 'Explicit biometric consent recorded. Face capture remains disabled until provider security clearance is completed.',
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
    const purpose = String(req.query?.purpose || 'ATTENDANCE_1_TO_1');
    if (purpose !== 'ATTENDANCE_1_TO_1' && purpose !== 'ATTENDANCE_1_TO_N') { res.status(400).json({ success: false, code: 'BIOMETRIC_PURPOSE_INVALID' }); return; }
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
        where: { subjectCadetId: requestedCadetId, purpose },
        orderBy: { consentedAt: 'desc' },
        select: {
          id: true,
          purpose: true,
          providerType: true,
          policyVersion: true,
          policyTextHash: true,
          consentedAt: true,
          revokedAt: true,
          revocationReason: true,
        },
      }),
    ]);

    const hasActiveConsent = Boolean(latestConsent && !latestConsent.revokedAt);
    const enrollmentMatchesConsent = Boolean(latestConsent && enrollment?.consentGrantId === latestConsent.id);
    const rawStatus = enrollment?.status || 'NOT_ENROLLED';
    const enrollmentStatus = hasActiveConsent && enrollmentMatchesConsent && ENROLLMENT_STATUS_VALUES.includes(rawStatus as any) ? rawStatus : 'NOT_ENROLLED';

    res.json({
      success: true,
      cadetId: requestedCadetId,
      biometricEnabled: false,
      providerCleared: false,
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
        purpose,
        policyVersion: purpose === 'ATTENDANCE_1_TO_N' ? BIOMETRIC_1_TO_N_POLICY_VERSION : BIOMETRIC_CONSENT_POLICY_VERSION,
        policyText: purpose === 'ATTENDANCE_1_TO_N' ? BIOMETRIC_1_TO_N_POLICY_TEXT : BIOMETRIC_CONSENT_POLICY_TEXT,
        policyTextHash: purpose === 'ATTENDANCE_1_TO_N' ? BIOMETRIC_1_TO_N_POLICY_HASH : BIOMETRIC_CONSENT_POLICY_HASH,
        consentAvailable: purpose !== 'ATTENDANCE_1_TO_N' || BIOMETRIC_1_TO_N_POLICY_PUBLISHED,
      },
    });
  } catch (error) {
    console.error('getBiometricEnrollmentStatus error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve biometric enrollment status.' });
  }
};

export const withdrawBiometricConsentAndEnrollment = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
    const submittedCadetId = req.body?.cadetId ?? req.query?.cadetId;
    if (req.user.role === 'CADET' && submittedCadetId !== undefined && String(submittedCadetId) !== req.user.id) {
      res.status(403).json({ success: false, code: 'BIOMETRIC_SUBJECT_MISMATCH', message: 'A cadet may withdraw consent only for their own account.' }); return;
    }
    const targetCadetId = req.user.role === 'CADET' ? req.user.id : String(submittedCadetId || req.user.id).trim();
    const purpose = String(req.body?.purpose || req.query?.purpose || 'ATTENDANCE_1_TO_1');
    if (purpose !== 'ATTENDANCE_1_TO_1' && purpose !== 'ATTENDANCE_1_TO_N') { res.status(400).json({ success: false, code: 'BIOMETRIC_PURPOSE_INVALID' }); return; }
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
      if (!(await lockBiometricSubjectLifecycle(tx, targetCadetId))) {
        throw new BiometricPolicyError('BIOMETRIC_SUBJECT_NOT_FOUND', 'Cadet account was not found.', 404);
      }
      const revokedGrants = await tx.biometricConsent.updateMany({
        where: { subjectCadetId: targetCadetId, purpose, revokedAt: null },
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
            purpose,
          }),
        },
      });

      return { revokedGrants: revokedGrants.count, deletedTemplates: deletedTemplates.count };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    res.json({
      success: true,
      enrollmentStatus: 'REVOKED',
      revokedConsentCount: result.revokedGrants,
      deletedTemplates: result.deletedTemplates,
      message: 'Biometric consent withdrawn and enrollment removed. Manual attendance and ordinary sign-in remain unaffected.',
    });
  } catch (error) {
    if ((error as any)?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'BIOMETRIC_WITHDRAWAL_CONFLICT', message: 'Consent state changed concurrently. Refresh status and retry withdrawal.' });
      return;
    }
    if (error instanceof BiometricPolicyError) {
      res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
      return;
    }
    console.error('withdrawBiometricConsentAndEnrollment error:', error);
    res.status(500).json({ success: false, message: 'Failed to withdraw biometric consent.' });
  }
};
