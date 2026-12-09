import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { Prisma, Role } from '@prisma/client';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';
import { reviewerCanAccessCadet } from '../services/reviewerScope';
import { nextApplicationStatus } from '../services/applicationReviewPolicy.service';
import { isApplicationReviewStageAvailable } from '../services/reviewWorkflow.service';
import { isSyntheticStagingReviewAccount } from '../services/syntheticTestAuthPolicy';

const isReviewRole = (role: string): boolean => ['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(role);

// 1. Get Pending Cadet Registrations (Phase 2 & Phase 3)
// Visible to SENIOR, PLATOON_SENIOR, and ADMIN_ANO
export const getPendingApplications = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    if (!isReviewRole(req.user.role)) {
      res.status(403).json({ success: false, message: 'You are not authorized to review cadet applications.' });
      return;
    }
    if (isSyntheticStagingReviewAccount(req.user)) {
      res.status(403).json({ success: false, message: 'Synthetic staging staff cannot access real cadet applications.' });
      return;
    }

    // Pending applications are those under review or returned/on hold
    const whereClause: any = {
      role: 'CADET',
      status: req.user.role === 'ADMIN_ANO' ? 'ANO_REVIEW' : { in: ['UNDER_REVIEW', 'HOLD', 'RETURNED'] },
    };

    if (req.user.role === 'SENIOR') {
      const [assignments, reviewer] = await Promise.all([
        prisma.seniorAssignment.findMany({ where: { seniorId: req.user.id }, select: { cadetId: true } }),
        prisma.user.findUnique({ where: { id: req.user.id }, select: { platoonName: true } }),
      ]);
      const scope = [
        ...(assignments.length ? [{ id: { in: assignments.map(({ cadetId }) => cadetId) } }] : []),
        ...(reviewer?.platoonName ? [{ requestedPlatoonName: reviewer.platoonName }] : []),
      ];
      whereClause.OR = scope.length ? scope : [{ id: { in: [] } }];
    } else if (req.user.role === 'PLATOON_SENIOR') {
      const platoons = await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName);
      whereClause.OR = [
        { requestedPlatoonName: { in: platoons } },
        { requestedPlatoonName: null, platoonName: { in: platoons } },
      ];
    }

    const applicationSelect = {
      id: true,
      fullName: true,
      regimentalNumber: true,
      collegeRollNumber: true,
      email: true,
      phone: true,
      year: true,
      branch: true,
      platoonName: true,
      requestedPlatoonName: true,
      battalion: true,
      company: true,
      group: true,
      team: true,
      profilePhotoUrl: true,
      enrollmentDetails: true,
      dateOfJoining: true,
      status: true,
      cadetCategory: true,
      createdAt: true,
      applicationReviews: {
        include: {
          reviewer: { select: { id: true, fullName: true, role: true, regimentalNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
    } satisfies Prisma.UserSelect;

    const candidates = await prisma.user.findMany({
      where: whereClause,
      select: applicationSelect,
      orderBy: { createdAt: 'desc' },
    });
    const pending = candidates.filter((application) =>
      isApplicationReviewStageAvailable(req.user!.role, application.status, application.applicationReviews)
    );

    let applications = pending;
    if (req.user.role === 'ADMIN_ANO' && pending.length > 0) {
      const enrollmentSummaries = await prisma.biometricTemplate.findMany({
        where: { cadetId: { in: pending.map(({ id }) => id) } },
        select: { cadetId: true, qualityScore: true, registeredAt: true },
      });
      const enrollmentByCadetId = new Map(enrollmentSummaries.map(({ cadetId, ...summary }) => [cadetId, summary]));
      applications = pending.map((application) => ({
        ...application,
        biometricTemplate: enrollmentByCadetId.get(application.id) || null,
      }));
    }

    res.json({
      success: true,
      count: applications.length,
      reviewerRole: req.user.role,
      applications,
    });
  } catch (error) {
    console.error('getPendingApplications error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve pending applications' });
  }
};

// 2. Get Application History & Full Profile (Phase 2 Full Profile Visibility)
export const getApplicationDetails = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    if (!isReviewRole(req.user.role)) {
      res.status(403).json({ success: false, message: 'You are not authorized to review cadet applications.' });
      return;
    }
    if (isSyntheticStagingReviewAccount(req.user)) {
      res.status(403).json({ success: false, message: 'Synthetic staging staff cannot access real cadet applications.' });
      return;
    }
    const { cadetId } = req.params;

    const applicationDetailSelect = {
      id: true,
      fullName: true,
      regimentalNumber: true,
      collegeRollNumber: true,
      email: true,
      phone: true,
      year: true,
      branch: true,
      platoonName: true,
      requestedPlatoonName: true,
      battalion: true,
      company: true,
      group: true,
      team: true,
      profilePhotoUrl: true,
      enrollmentDetails: true,
      dateOfJoining: true,
      status: true,
      cadetCategory: true,
      createdAt: true,
      applicationReviews: {
        include: {
          reviewer: { select: { id: true, fullName: true, role: true, regimentalNumber: true } },
        },
        orderBy: { createdAt: 'asc' },
      },
    } satisfies Prisma.UserSelect;
    const cadet = await prisma.user.findUnique({
      where: { id: String(cadetId), role: Role.CADET },
      select: applicationDetailSelect,
    });

    if (!cadet) {
      res.status(404).json({ success: false, message: 'Cadet application record not found' });
      return;
    }

    if (!isApplicationReviewStageAvailable(req.user.role, cadet.status, cadet.applicationReviews)) {
      res.status(409).json({ success: false, message: 'This application is not awaiting review at your stage.' });
      return;
    }

    const seniorAssignments = req.user.role === 'SENIOR'
      ? (await prisma.seniorAssignment.findMany({ where: { seniorId: req.user.id }, select: { cadetId: true } })).map(({ cadetId: assignedId }) => assignedId)
      : [];
    const seniorProfile = req.user.role === 'SENIOR'
      ? await prisma.user.findUnique({ where: { id: req.user.id }, select: { platoonName: true } })
      : null;
    const authorizedPlatoons = req.user.role === 'PLATOON_SENIOR'
      ? await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName)
      : [];
    if (!reviewerCanAccessCadet({
      role: req.user.role,
      cadetId: cadet.id,
      seniorAssignments,
      cadetPlatoon: cadet.requestedPlatoonName || cadet.platoonName,
      authorizedPlatoons: req.user.role === 'SENIOR' && seniorProfile?.platoonName
        ? [seniorProfile.platoonName]
        : authorizedPlatoons,
    })) {
      res.status(403).json({ success: false, message: 'Cadet application is outside your authorized review scope.' });
      return;
    }

    if (req.user.role === 'ADMIN_ANO') {
      const biometricTemplate = await prisma.biometricTemplate.findUnique({
        where: { cadetId: cadet.id },
        select: { qualityScore: true, registeredAt: true },
      });
      res.json({ success: true, cadet: { ...cadet, biometricTemplate } });
      return;
    }
    res.json({ success: true, cadet });
  } catch (error) {
    console.error('getApplicationDetails error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve application details' });
  }
};

// 3. Process Review Action (Phases 3, 4, 5 — Atomic Concurrency Protection + Audit Trail)
export const processReviewAction = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { cadetId } = req.params;
    const { action, remarks } = req.body;

    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const reviewerRole = req.user.role;
    if (!isReviewRole(reviewerRole)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: You do not have authority to review cadet applications.',
      });
      return;
    }
    if (isSyntheticStagingReviewAccount(req.user)) {
      res.status(403).json({ success: false, message: 'Synthetic staging staff cannot review real cadet applications.' });
      return;
    }

    const normalizedAction = String(action || '').toUpperCase().trim();
    const validActions = ['FORWARD', 'APPROVE', 'REJECT', 'HOLD', 'RETURN', 'CORRECTION_REQUESTED'];
    if (!validActions.includes(normalizedAction)) {
      res.status(400).json({ success: false, message: 'Invalid review action specified' });
      return;
    }

    if (reviewerRole === 'ADMIN_ANO' && normalizedAction === 'FORWARD') {
      res.status(400).json({ success: false, message: 'Admin/ANO must make a final approve, return, or reject decision.' });
      return;
    }
    if (reviewerRole !== 'ADMIN_ANO' && normalizedAction === 'REJECT') {
      res.status(403).json({ success: false, message: 'Only Admin/ANO may make the final rejection decision. Return the dossier for correction if needed.' });
      return;
    }

    const normalizedRemarks = typeof remarks === 'string' ? remarks.trim() : '';
    if (!normalizedRemarks) {
      res.status(400).json({ success: false, message: 'Review remarks are required.' });
      return;
    }
    if (normalizedRemarks.length > 2000) {
      res.status(400).json({ success: false, message: 'Review remarks must be 2,000 characters or fewer.' });
      return;
    }

    // Execute atomic transaction with concurrency check (Phase 3 & 4)
    const result = await prisma.$transaction(async (tx) => {
      // Lock the application row so two reviewers cannot both act on the same
      // unchanged status while creating separate review records.
      await tx.$queryRaw`SELECT "id" FROM "public"."User" WHERE "id" = ${String(cadetId)} FOR UPDATE`;

      // Fetch fresh cadet record inside transaction
      const cadet = await tx.user.findUnique({
        where: { id: String(cadetId) },
        include: {
          applicationReviews: {
            include: {
              reviewer: { select: { id: true, fullName: true, role: true } },
            },
            orderBy: { createdAt: 'desc' },
          },
        },
      });

      if (!cadet) {
        throw { statusCode: 404, message: 'Cadet application not found' };
      }
      if (cadet.role !== Role.CADET) {
        throw { statusCode: 404, message: 'Cadet application not found' };
      }

      if (!isApplicationReviewStageAvailable(reviewerRole, cadet.status, cadet.applicationReviews)) {
        throw { statusCode: 409, message: 'This application is not awaiting review at your stage. Refresh the queue.' };
      }

      const seniorAssignments = reviewerRole === 'SENIOR'
        ? (await tx.seniorAssignment.findMany({ where: { seniorId: req.user!.id }, select: { cadetId: true } })).map(({ cadetId: assignedId }) => assignedId)
        : [];
      const seniorProfile = reviewerRole === 'SENIOR'
        ? await tx.user.findUnique({ where: { id: req.user!.id }, select: { platoonName: true } })
        : null;
      const authorizedPlatoons = reviewerRole === 'PLATOON_SENIOR'
        ? await resolvePlatoonSeniorScope(req.user!.id, req.user!.platoonName, tx)
        : [];
      if (!reviewerCanAccessCadet({
        role: reviewerRole,
        cadetId: cadet.id,
        seniorAssignments,
        cadetPlatoon: cadet.requestedPlatoonName || cadet.platoonName,
        authorizedPlatoons: reviewerRole === 'SENIOR' && seniorProfile?.platoonName
          ? [seniorProfile.platoonName]
          : authorizedPlatoons,
      })) {
        throw { statusCode: 403, message: 'Cadet application is outside your authorized review scope.' };
      }

      // Check if registration was already finalized
      if (cadet.status === 'ACTIVE' || cadet.status === 'APPROVED') {
        throw {
          statusCode: 400,
          message: 'This cadet application has already received final approval and is active.',
        };
      }

      // Determine stage and target status
      let stage = 'SENIOR_REVIEW';
      if (reviewerRole === 'PLATOON_SENIOR') {
        stage = 'PLATOON_SENIOR_REVIEW';
      } else if (reviewerRole === 'ADMIN_ANO') {
        stage = 'ANO_FINAL_APPROVAL';
      }

      const newStatus = nextApplicationStatus(reviewerRole, normalizedAction);
      if (!newStatus) throw { statusCode: 400, message: 'This reviewer cannot perform the requested application action.' };

      let finalAssignedPlatoonName: string | null = null;
      if (reviewerRole === 'ADMIN_ANO' && normalizedAction === 'APPROVE') {
        if (!cadet.emailVerified || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cadet.email)) {
          throw { statusCode: 409, message: 'A verified email address is required before final approval.' };
        }
        const requestedAssignment = String(req.body.platoonName || '').trim();
        if (!requestedAssignment) {
          throw { statusCode: 400, message: 'Assign a current platoon before final approval.' };
        }
        const assignedPlatoons = await tx.$queryRaw<Array<{ name: string }>>`
          SELECT "name" FROM "public"."Platoon" WHERE "name" = ${requestedAssignment} FOR KEY SHARE
        `;
        const assignedPlatoon = assignedPlatoons[0];
        if (!assignedPlatoon) {
          throw { statusCode: 400, message: 'Select a current platoon before final approval.' };
        }
        finalAssignedPlatoonName = assignedPlatoon.name;
      }

      const transition = await tx.user.updateMany({
        where: { id: cadet.id, status: cadet.status },
        data: { status: newStatus },
      });
      if (transition.count !== 1) {
        throw { statusCode: 409, message: 'This application was updated by another reviewer. Refresh the queue and try again.' };
      }

      // 1. Create Review Record
      const reviewRecord = await tx.reviewRecord.create({
        data: {
          cadetId: cadet.id,
          reviewerId: req.user!.id,
          stage,
          action: normalizedAction === 'APPROVE' && reviewerRole !== 'ADMIN_ANO' ? 'FORWARD' : normalizedAction,
          remarks: normalizedRemarks,
        },
        include: {
          reviewer: { select: { fullName: true, role: true } },
        },
      });

      // 3. Update Cadet User Record
      const cadetUpdateData: any = { status: newStatus };
      if (finalAssignedPlatoonName) cadetUpdateData.platoonName = finalAssignedPlatoonName;
      if (req.body.team) {
        cadetUpdateData.team = String(req.body.team).trim();
      }

      const updatedCadet = await tx.user.update({
        where: { id: cadet.id },
        data: cadetUpdateData,
        select: {
          id: true,
          fullName: true,
          regimentalNumber: true,
          collegeRollNumber: true,
          email: true,
          phone: true,
          year: true,
          branch: true,
          platoonName: true,
          requestedPlatoonName: true,
          team: true,
          status: true,
        },
      });

      // 3. Persist in AuditLog (Phase 5)
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName || req.user!.email,
          action: `CADET_REGISTRATION_${normalizedAction}`,
          targetType: 'CADET_ENROLLMENT',
          targetId: cadet.id,
          details: JSON.stringify({
            cadetName: cadet.fullName,
            regimentalNumber: cadet.regimentalNumber,
            reviewerRole,
            previousStatus: cadet.status,
            newStatus,
            stage,
            remarks: normalizedRemarks,
          }),
        },
      });

      // 4. Record Activity Timeline Event (Phase 5)
      const timelineTitle =
        reviewerRole === 'ADMIN_ANO'
          ? normalizedAction === 'APPROVE'
            ? 'Enrollment Commissioned — Cadet Active'
            : normalizedAction === 'REJECT'
            ? 'Registration Rejected by ANO'
            : 'Registration Dossier Returned for Corrections'
          : `Registration Dossier Advanced to Admin/ANO by ${reviewerRole === 'SENIOR' ? 'Senior Cadet' : 'Platoon Senior'}`;

      const timelineDesc = normalizedRemarks;

      await tx.timelineEvent.create({
        data: {
          cadetId: cadet.id,
          category: 'REGISTRATION',
          title: timelineTitle,
          description: timelineDesc,
          actorId: req.user!.id,
          actorRole: req.user!.role as Role,
          metadata: JSON.stringify({
            stage,
            action: normalizedAction,
            previousStatus: cadet.status,
            newStatus,
          }),
        },
      });

      if (reviewerRole === 'ADMIN_ANO' && normalizedAction === 'APPROVE' && newStatus === 'ACTIVE') {
        await tx.notification.createMany({
          data: [{
            userId: cadet.id,
            title: 'NCC Registration Approved',
            message: `Dear ${cadet.fullName}, your NCC registration has been approved by the ANO/Admin. Your cadet account is now active. Sign in with your registered credentials and complete the standard login verification steps.`,
            type: 'REGISTRATION_APPROVED',
            priority: 'HIGH',
            referenceType: 'CADET_REGISTRATION_APPROVAL',
            referenceId: cadet.id,
            // Key by the committed approval review so a later correction and
            // re-approval gets its own notification while retries of this
            // approval remain idempotent.
            eventKey: `cadet-registration-approved:${cadet.id}:${reviewRecord.id}`,
            securityMandatory: true,
          }],
          skipDuplicates: true,
        });
      }

      return { reviewRecord, updatedCadet, newStatus };
    });

    res.json({
      success: true,
      message: `Cadet application for ${result.updatedCadet.fullName} processed successfully as ${normalizedAction} (${result.newStatus}).`,
      reviewRecord: result.reviewRecord,
      cadet: result.updatedCadet,
    });
  } catch (error: any) {
    console.error('processReviewAction error:', error);
    const statusCode = error?.statusCode || 500;
    const message = error?.message || 'Failed to process application review';
    res.status(statusCode).json({ success: false, message });
  }
};
