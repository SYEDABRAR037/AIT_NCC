import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { Prisma, Role } from '@prisma/client';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';
import { reviewerCanAccessCadet } from '../services/reviewerScope';
import { nextApplicationStatus } from '../services/applicationReviewPolicy.service';

// 1. Get Pending Cadet Registrations (Phase 2 & Phase 3)
// Visible to SENIOR, PLATOON_SENIOR, and ADMIN_ANO
export const getPendingApplications = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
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
      createdAt: true,
      applicationReviews: {
        include: {
          reviewer: { select: { id: true, fullName: true, role: true, regimentalNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
    } satisfies Prisma.UserSelect;

    const pending = await prisma.user.findMany({
      where: whereClause,
      select: applicationSelect,
      orderBy: { createdAt: 'desc' },
    });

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
    if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(reviewerRole)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: You do not have authority to review cadet applications.',
      });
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

    if (normalizedAction === 'REJECT' && !String(remarks || '').trim()) {
      res.status(400).json({ success: false, message: 'A rejection reason is required.' });
      return;
    }

    // Execute atomic transaction with concurrency check (Phase 3 & 4)
    const result = await prisma.$transaction(async (tx) => {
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

      if (reviewerRole === 'ADMIN_ANO' && cadet.status !== 'ANO_REVIEW') {
        throw { statusCode: 409, message: 'This application is not awaiting Admin/ANO final review.' };
      }
      if (reviewerRole !== 'ADMIN_ANO' && cadet.status === 'ANO_REVIEW') {
        throw { statusCode: 409, message: 'A Senior or Platoon Senior has already advanced this application to Admin/ANO.' };
      }
      if (reviewerRole !== 'ADMIN_ANO' && !['UNDER_REVIEW', 'HOLD', 'RETURNED'].includes(cadet.status)) {
        throw { statusCode: 409, message: 'This application is not available for peer review.' };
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
        const requestedAssignment = String(req.body.platoonName || '').trim();
        if (!requestedAssignment) {
          throw { statusCode: 400, message: 'Assign a current platoon before final approval.' };
        }
        const assignedPlatoon = await tx.platoon.findUnique({ where: { name: requestedAssignment }, select: { name: true } });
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
          remarks: remarks ? String(remarks).trim() : null,
        },
        include: {
          reviewer: { select: { fullName: true, role: true } },
        },
      });

      // 2. Assignment resolution on ANO Final Approval (Phase 13 & 14)
      if (reviewerRole === 'ADMIN_ANO' && newStatus === 'ACTIVE') {
        let designatedSeniorId = req.body.seniorId ? String(req.body.seniorId).trim() : null;

        // If not explicitly provided in request body, automatically link to the Senior Cadet
        // who reviewed and endorsed this application during the review pipeline
        if (!designatedSeniorId) {
          const endorsingSeniorReview = cadet.applicationReviews.find(
            (r) => (r.stage === 'SENIOR_REVIEW' || r.stage === 'SENIOR_FORWARDED') && r.reviewer?.role === 'SENIOR'
          );
          if (endorsingSeniorReview) {
            designatedSeniorId = endorsingSeniorReview.reviewerId;
          }
        }

        if (designatedSeniorId) {
          const mentor = await tx.user.findUnique({
            where: { id: designatedSeniorId },
            select: { id: true, role: true, status: true },
          });
          if (mentor?.role !== 'SENIOR' || !['ACTIVE', 'APPROVED'].includes(mentor.status)) {
            throw { statusCode: 400, message: 'Choose an active Senior Cadet mentor, or leave the mentor unassigned.' };
          }
          await tx.seniorAssignment.upsert({
            where: { cadetId: cadet.id },
            update: { seniorId: designatedSeniorId },
            create: { cadetId: cadet.id, seniorId: designatedSeniorId },
          });
        }
      }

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
            remarks: remarks ? String(remarks).trim() : null,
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

      const timelineDesc = remarks
        ? String(remarks).trim()
        : `Reviewed and processed by ${req.user!.fullName} (${reviewerRole}). Status: ${newStatus}.`;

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
