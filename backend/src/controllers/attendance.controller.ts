import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { nccCalendarDayBounds } from '../services/nccCalendarDate.service';
import { assignedDrillPlatoonNames, drillInstructorCanAccessTarget } from '../services/drillInstructorScope';
import { lockBiometricSubjectLifecycle } from '../services/biometricLifecycleLock.service';
import {
  triggerPresentAttendanceNotifications,
  triggerAbsentAttendanceNotifications,
  getSessionNotificationAuditLedger,
  maskPhoneNumber,
} from '../services/attendanceNotification.service';

export type BiometricVerificationBinding = {
  cadetId: string;
  enrollmentId: string;
  consentGrantId: string;
  encryptedTemplateSha256: string;
  purpose: 'ATTENDANCE_1_TO_1' | 'ATTENDANCE_1_TO_N';
  providerId?: string;
  modelName?: string;
  modelVersion?: string;
  descriptorFormat?: string;
  policyVersion?: string;
  policyTextHash?: string;
};

type TrustedBiometricWrite = {
  cadetId: string;
  confidenceScore: number;
  providerId: string;
  livenessOutcome: string;
  leaseToken: string;
  verificationBinding?: BiometricVerificationBinding;
  requiredCadetStatus?: 'ACTIVE';
};

export function matchesBiometricVerificationBinding(
  binding: BiometricVerificationBinding,
  current: { id: string; cadetId: string; consentGrantId: string | null; encryptedTemplate: string | null; providerId?: string | null },
): boolean {
  return current.cadetId === binding.cadetId
    && current.id === binding.enrollmentId
    && current.consentGrantId === binding.consentGrantId
    && (!binding.providerId || current.providerId === binding.providerId)
    && Boolean(current.encryptedTemplate)
    && createHash('sha256').update(current.encryptedTemplate!, 'utf8').digest('hex') === binding.encryptedTemplateSha256;
}
const trustedBiometricWrites = new WeakMap<object, TrustedBiometricWrite>();

/** Internal bridge only. HTTP callers cannot create the proof stored in this WeakMap. */
export async function recordVerifiedBiometricAttendance(
  req: AuthRequest,
  res: Response,
  proof: TrustedBiometricWrite,
): Promise<void> {
  trustedBiometricWrites.set(req, proof);
  req.body = { cadetId: proof.cadetId, status: 'PRESENT' };
  try { await markAttendance(req, res); } finally { trustedBiometricWrites.delete(req); }
}

const rejectUnclearedBiometricOperation = (res: Response): void => {
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_PROVIDER_NOT_CLEARED',
    message: 'Biometric attendance is unavailable. Use the authorized manual attendance workflow.',
  });
};

// ============================================================
// PHASE 10: ATTENDANCE MANAGEMENT SYSTEM
// ============================================================

// ---------------------------------------------------------------------------
// Helper: Resolve the set of cadet IDs that the calling officer may manage.
// - ADMIN_ANO: all active cadets.
// - DRILL_INSTRUCTOR: cadets only in explicit DrillInstructorAssignment platoons.
// - PLATOON_SENIOR: cadets in the authenticated officer's assigned platoons.
// - SENIOR: cadets explicitly assigned via SeniorAssignment.
// ---------------------------------------------------------------------------
export async function getAuthorizedCadetIds(
  role: string,
  userId: string,
  db: any = prisma,
): Promise<string[] | null> {
  // null means "no restriction — return all active cadets" and is reserved for ANO/Admin.
  if (role === 'ADMIN_ANO') return null;

  if (role === 'DRILL_INSTRUCTOR') {
    const assignments = await db.drillInstructorAssignment.findMany({
      where: { drillInstructorId: userId },
      select: { platoon: { select: { name: true } } },
    });
    const assignedNames = assignedDrillPlatoonNames(assignments);
    if (assignedNames.length === 0) return [];
    const cadets = await db.user.findMany({
      where: { role: 'CADET', platoonName: { in: assignedNames } },
      select: { id: true },
    });
    return cadets.map(({ id }: { id: string }) => id);
  }

  if (role === 'PLATOON_SENIOR') {
    const officer = await db.user.findUnique({ where: { id: userId }, select: { platoonName: true } });
    const platoons = await resolvePlatoonSeniorScope(userId, officer?.platoonName, db);
    const cadets = await db.user.findMany({ where: { role: 'CADET', platoonName: { in: platoons } }, select: { id: true } });
    return cadets.map(({ id }: { id: string }) => id);
  }

  if (role === 'SENIOR') {
    const assignments = await db.seniorAssignment.findMany({
      where: { seniorId: userId },
      select: { cadetId: true },
    });
    return assignments.map((a: { cadetId: string }) => a.cadetId);
  }

  return [];
}

/** Reuse the attendance-session listing policy for both list and detail access. */
export async function getAttendanceSessionAccessScope(role: string, userId: string, db: any = prisma): Promise<{
  authorizedCadetIds: string[] | null;
  where: Record<string, any>;
}> {
  // Drill Instructor authorization is based on assigned platoons, not session
  // ownership or historic attendance. In particular, ownership must not make
  // a session outside the current assignment visible.
  if (role === 'DRILL_INSTRUCTOR') {
    const assignments = await db.drillInstructorAssignment.findMany({
      where: { drillInstructorId: userId },
      select: { platoon: { select: { name: true } } },
    });
    const assignedPlatoons = assignedDrillPlatoonNames(assignments);
    const cadets = assignedPlatoons.length
      ? await db.user.findMany({
        where: { role: 'CADET', platoonName: { in: assignedPlatoons } },
        select: { id: true },
      })
      : [];
    return {
      authorizedCadetIds: cadets.map(({ id }: { id: string }) => id),
      where: { OR: [
        { targetPlatoon: { in: assignedPlatoons } },
        ...(cadets.length ? [{ targetPlatoon: { in: ['All Cadets', 'Unit Contingent', 'Senior Division', 'Senior Wing'] } }] : []),
      ] },
    };
  }

  const authorizedCadetIds = await getAuthorizedCadetIds(role, userId, db);
  if (authorizedCadetIds === null) return { authorizedCadetIds, where: {} };

  const authorizedCadets = await db.user.findMany({
    where: { id: { in: authorizedCadetIds } },
    select: { platoonName: true },
  });
  const targetPlatoons = [...new Set(authorizedCadets.map((cadet: { platoonName: string | null }) => cadet.platoonName))];
  const visibilityConditions = [
    ...(targetPlatoons.length ? [{ targetPlatoon: { in: targetPlatoons } }] : []),
    ...(authorizedCadetIds.length ? [{ targetPlatoon: { in: ['All Cadets', 'Unit Contingent', 'Senior Division', 'Senior Wing'] } }] : []),
    ...(authorizedCadetIds.length ? [{ attendance: { some: { cadetId: { in: authorizedCadetIds } } } }] : []),
  ];

  return { authorizedCadetIds, where: visibilityConditions.length ? { OR: visibilityConditions } : { id: { in: [] } } };
}

export async function mayAccessAttendanceSession(role: string, userId: string, session: { id: string }, db: any = prisma): Promise<boolean> {
  if (role === 'ADMIN_ANO') return true;
  const scope = await getAttendanceSessionAccessScope(role, userId, db);
  if (scope.authorizedCadetIds === null) return true;
  const visible = await db.trainingSession.findFirst({ where: { id: session.id, ...scope.where }, select: { id: true } });
  return Boolean(visible);
}

export async function drillInstructorMayAccessTarget(role: string, userId: string, targetPlatoon?: string | null, db: any = prisma): Promise<boolean> {
  if (role !== 'DRILL_INSTRUCTOR') return true;
  const assignments = await db.drillInstructorAssignment.findMany({
    where: { drillInstructorId: userId },
    select: { platoon: { select: { name: true } } },
  });
  return drillInstructorCanAccessTarget(assignedDrillPlatoonNames(assignments), targetPlatoon);
}

type AttendanceReportingCadet = {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string | null;
  platoonName: string | null;
  phone: string | null;
  wingCategory?: string | null;
  cadetCategory?: 'SW' | 'SD' | null;
};

export async function getSessionReportingRoster(role: string, userId: string, targetPlatoon: string, _date: Date, db: any = prisma): Promise<AttendanceReportingCadet[]> {
  const where: Record<string, any> = { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } };
  if (targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)) where.platoonName = targetPlatoon;
  const authorizedIds = await getAuthorizedCadetIds(role, userId, db);
  if (authorizedIds !== null) where.id = { in: authorizedIds };
  return db.user.findMany({
    where,
    select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, phone: true, wingCategory: true, cadetCategory: true },
  });
}

export async function getApprovedLeaveCadetIds(db: any, cadetIds: string[], date: Date): Promise<Set<string>> {
  if (!cadetIds.length) return new Set();
  const bounds = nccCalendarDayBounds(date);
  const leaves = await db.leave.findMany({
    where: { cadetId: { in: cadetIds }, status: 'APPROVED', startDate: { lte: bounds.end }, endDate: { gte: bounds.start } },
    select: { cadetId: true },
  });
  return new Set(leaves.map((leave: { cadetId: string }) => leave.cadetId));
}

export async function getEligibleCadetsForMuster(role: string, userId: string, targetPlatoon: string, date: Date, db: any = prisma): Promise<AttendanceReportingCadet[]> {
  const sessionDateStart = new Date(date);
  sessionDateStart.setUTCHours(0, 0, 0, 0);
  const sessionDateEnd = new Date(date);
  sessionDateEnd.setUTCHours(23, 59, 59, 999);
  const whereClause: any = {
    role: 'CADET',
    status: { in: ['APPROVED', 'ACTIVE'] },
    leaves: { none: { status: 'APPROVED', startDate: { lte: sessionDateEnd }, endDate: { gte: sessionDateStart } } },
  };

  if (targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)) {
    whereClause.platoonName = targetPlatoon;
  }
  const authorizedIds = await getAuthorizedCadetIds(role, userId, db);
  if (authorizedIds !== null) whereClause.id = { in: authorizedIds };

  return db.user.findMany({
    where: whereClause,
    select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, phone: true },
  });
}

export const previewAttendanceEligibility = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || !['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'You are not authorized to calculate attendance eligibility.' });
      return;
    }
    const { activity, date, targetPlatoon } = req.body;
    if (!String(activity || '').trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      res.status(400).json({ success: false, message: 'Select a training activity and valid parade date.' });
      return;
    }
    const sessionDate = new Date(`${date}T12:00:00.000Z`);
    if (Number.isNaN(sessionDate.getTime())) {
      res.status(400).json({ success: false, message: 'Select a valid parade date.' });
      return;
    }
    let effectivePlatoon = String(targetPlatoon || (req.user.role === 'PLATOON_SENIOR' ? req.user.platoonName : 'Unit Contingent'));
    let authorizedTargetPlatoons: string[] | undefined;
    if (req.user.role === 'DRILL_INSTRUCTOR') {
      const assignments = await prisma.drillInstructorAssignment.findMany({
        where: { drillInstructorId: req.user.id },
        select: { platoon: { select: { name: true } } },
      });
      if (!assignedDrillPlatoonNames(assignments).length) {
        res.status(403).json({ success: false, message: 'No assigned platoon is available for this attendance session.' });
        return;
      }
      effectivePlatoon = 'Unit Contingent';
    }
    if (req.user.role === 'PLATOON_SENIOR') {
      const platoons = await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName);
      authorizedTargetPlatoons = platoons;
      if (!targetPlatoon) effectivePlatoon = req.user.platoonName || platoons[0] || '';
      if (!platoons.includes(effectivePlatoon)) {
        res.status(403).json({ success: false, message: 'Target platoon is outside your authorized scope.' });
        return;
      }
    }
    const cadets = await getEligibleCadetsForMuster(req.user.role, req.user.id, effectivePlatoon, sessionDate);
    res.json({
      success: true,
      expectedCount: cadets.length,
      targetPlatoon: effectivePlatoon,
      ...(authorizedTargetPlatoons ? { authorizedTargetPlatoons } : {}),
    });
  } catch (error) {
    console.error('previewAttendanceEligibility error:', error);
    res.status(500).json({ success: false, message: 'Unable to calculate eligible cadets.' });
  }
};

// 1. Create an Attendance Session (Platoon Senior / Senior / Admin)
export const createAttendanceSession = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    // Session creation starts the manual roster; scanner leasing remains limited
    // to Senior and Platoon Senior by the dedicated scanner routes.
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: 'Unauthorized: Only Platoon Seniors and Seniors can start attendance sessions.',
      });
      return;
    }

    const { title, activity, timing, startTime, location, focus, targetPlatoon, date } = req.body;

    if (!activity) {
      res.status(400).json({ success: false, message: 'Activity is required' });
      return;
    }

    const sessionDate = date ? new Date(date) : new Date();
    let effectivePlatoon = String(targetPlatoon || (req.user.role === 'PLATOON_SENIOR' ? req.user.platoonName : 'Unit Contingent'));
    const effectiveTitle = title ? String(title).trim() : `${activity} — Parade Muster`;

    if (req.user.role === 'DRILL_INSTRUCTOR') {
      const assignments = await prisma.drillInstructorAssignment.findMany({
        where: { drillInstructorId: req.user.id },
        select: { platoon: { select: { name: true } } },
      });
      if (!assignedDrillPlatoonNames(assignments).length) {
        res.status(403).json({ success: false, message: 'No assigned platoon is available for this attendance session.' });
        return;
      }
      effectivePlatoon = 'Unit Contingent';
    }

    if (req.user.role === 'PLATOON_SENIOR') {
      const platoons = await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName);
      if (!targetPlatoon) effectivePlatoon = req.user.platoonName || platoons[0] || '';
      if (!platoons.includes(effectivePlatoon)) {
        res.status(403).json({ success: false, message: 'Target platoon is outside your authorized scope.' });
        return;
      }
    }

    // Recalculate from authenticated role and current database state; never accept a client count.
    const eligibleCadets = await getEligibleCadetsForMuster(req.user.role, req.user.id, effectivePlatoon, sessionDate);

    const session = await prisma.trainingSession.create({
      data: {
        title: effectiveTitle,
        activity: String(activity).trim(),
        timing: timing ? String(timing).trim() : '0600 - 0730 hrs',
        startTime: startTime ? String(startTime).trim() : '06:00',
        location: location ? String(location).trim() : 'AIT Parade Grounds',
        focus: focus ? String(focus).trim() : 'Live Biometric Muster',
        conductedBy: req.user.id,
        creatorRole: req.user.role,
        targetPlatoon: effectivePlatoon,
        status: 'ACTIVE',
        expectedCount: eligibleCadets.length,
        presentCount: 0,
        absentCount: 0,
        date: sessionDate,
      },
    });

    // IMPORTANT: Per strict requirement, do NOT pre-mark cadets Present!
    // The session begins in ACTIVE state with 0 present records.
    // Present records are created one-by-one as cadets step in front of the camera.

    res.status(201).json({
      success: true,
      message: `Live attendance session started. ${eligibleCadets.length} eligible cadets expected.`,
      session,
      expectedCount: eligibleCadets.length,
      eligibleCadets: eligibleCadets.map((c: AttendanceReportingCadet) => ({
        id: c.id,
        fullName: c.fullName,
        regimentalNumber: c.regimentalNumber,
        platoonName: c.platoonName,
      })),
    });
  } catch (error) {
    console.error('createAttendanceSession error:', error);
    res.status(500).json({ success: false, message: 'Failed to create attendance session' });
  }
};

// 2. Get all sessions (scoped by role)
export const getAttendanceSessions = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const authorizedIds = sessionScope.authorizedCadetIds;

    const sessions = await prisma.trainingSession.findMany({
      where: sessionScope.where,
      include: {
        attendance: {
          select: {
            status: true,
            cadetId: true,
          },
        },
        _count: {
          select: { attendance: true },
        },
      },
      orderBy: { date: 'desc' },
      take: 50,
    });

    res.json({
      success: true,
      count: sessions.length,
      sessions: sessions.map((s) => {
        const attendance = authorizedIds === null ? s.attendance : s.attendance.filter((record) => authorizedIds.includes(record.cadetId));
        return {
          ...s,
          attendance,
          presentCount: attendance.filter((a) => a.status === 'PRESENT').length,
          absentCount: attendance.filter((a) => a.status === 'ABSENT').length,
          excusedCount: attendance.filter((a) => a.status === 'EXCUSED').length,
          totalEnrolled: attendance.length,
        };
      }),
    });
  } catch (error) {
    console.error('getAttendanceSessions error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve attendance sessions' });
  }
};

// 3. Get attendance records for a specific session
export const getSessionAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    const { sessionId } = req.params;
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);

    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      include: {
        attendance: {
          include: {
            cadet: {
              select: {
                id: true,
                fullName: true,
                regimentalNumber: true,
                collegeRollNumber: true,
                platoonName: true,
                year: true,
                branch: true,
              },
            },
          },
          orderBy: { cadet: { fullName: 'asc' } },
        },
      },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }

    const authorizedIds = sessionScope.authorizedCadetIds;
    if (authorizedIds !== null) {
      session.attendance = session.attendance.filter((record) => authorizedIds.includes(record.cadetId));
    }

    res.json({ success: true, session });
  } catch (error) {
    console.error('getSessionAttendance error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve session attendance' });
  }
};

// 4. Mark / Update attendance for a cadet in a session
export const markAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance to mark attendance.' });
      return;
    }

    const { sessionId } = req.params;
    const biometricProof = trustedBiometricWrites.get(req);
    const { cadetId, status } = req.body;
    const correctionReason = typeof req.body?.correctionReason === 'string' ? req.body.correctionReason.trim() : '';

    const validStatuses = ['PRESENT', 'ABSENT', 'EXCUSED'];
    if (!validStatuses.includes(status)) {
      res.status(400).json({ success: false, message: 'Status must be PRESENT, ABSENT, or EXCUSED' });
      return;
    }

    // 1. Session Existence & Closed Session Validation
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      select: {
        id: true, title: true, activity: true, date: true, status: true, expectedCount: true,
        targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true,
      },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }

    if (!(await drillInstructorMayAccessTarget(req.user.role, req.user.id, session.targetPlatoon))) {
      res.status(403).json({ success: false, message: 'Attendance session is outside your assigned platoon scope.' });
      return;
    }

    if (session.status === 'CLOSED') {
      res.status(400).json({
        success: false,
        code: 'SESSION_CLOSED',
        message: 'This attendance session has ended and is CLOSED. No further attendance can be marked.',
      });
      return;
    }
    if (session.status !== 'ACTIVE') {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: `Cannot mark attendance while session status is ${session.status}.` });
      return;
    }

    // 2. Cadet Eligibility Check
    const eligibleCadet = await prisma.user.findFirst({
      where: { id: String(cadetId), role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
      select: { id: true, fullName: true, regimentalNumber: true, phone: true },
    });
    if (!eligibleCadet) {
      res.status(409).json({
        success: false,
        code: 'CADET_NOT_ACTIVE',
        message: 'Attendance can only be changed for an active or approved cadet. Historical attendance is preserved.',
      });
      return;
    }

    // 3. Senior Mentor Squad Scope Authorization
    const authorizedIds = sessionScope.authorizedCadetIds;
    if (!attendanceCadetInScope(authorizedIds, eligibleCadet.id)) {
      res.status(403).json({
        success: false,
        code: 'NOT_ELIGIBLE',
        message: 'Cadet is not assigned to your senior mentor squad.',
      });
      return;
    }

    // 4. Approved Leave Conflict Validation (Blocks conflicting PRESENT status)
    if (status === 'PRESENT') {
      const sessionDateStart = new Date(session.date);
      sessionDateStart.setUTCHours(0, 0, 0, 0);
      const sessionDateEnd = new Date(session.date);
      sessionDateEnd.setUTCHours(23, 59, 59, 999);

      const approvedLeave = await prisma.leave.findFirst({
        where: {
          cadetId: eligibleCadet.id,
          status: 'APPROVED',
          startDate: { lte: sessionDateEnd },
          endDate: { gte: sessionDateStart },
        },
      });

      if (approvedLeave) {
        res.status(400).json({
          success: false,
          code: 'APPROVED_LEAVE',
          cadet: {
            id: eligibleCadet.id,
            fullName: eligibleCadet.fullName,
            regimentalNumber: eligibleCadet.regimentalNumber,
            leaveReason: approvedLeave.reason,
          },
          message: 'Absent — Approved Leave. Cadet has an authorized leave sanction for this date.',
        });
        return;
      }
    }

    // 5. Existing Attendance Lookup & Duplicate PRESENT Prevention
    const existingAttendance = await prisma.trainingAttendance.findUnique({
      where: {
        sessionId_cadetId: {
          sessionId: session.id,
          cadetId: eligibleCadet.id,
        },
      },
    });

    if (existingAttendance && existingAttendance.status !== status && correctionReason.length < 8) {
      res.status(400).json({ success: false, code: 'CORRECTION_REASON_REQUIRED', message: 'A correction reason of at least 8 characters is required.' });
      return;
    }

    if (status === 'PRESENT' && existingAttendance && existingAttendance.status === 'PRESENT') {
      res.status(409).json({
        success: false,
        code: 'ALREADY_MARKED',
        duplicate: true,
        message: `${eligibleCadet.fullName} is already marked PRESENT for this session.`,
        cadet: {
          id: eligibleCadet.id,
          fullName: eligibleCadet.fullName,
          regimentalNumber: eligibleCadet.regimentalNumber,
        },
        markedTime: new Date(existingAttendance.createdAt).toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }),
      });
      return;
    }

    let verifiedBy = `${req.user.fullName} (${req.user.role})`;
    const now = new Date();

    // 6. Atomic Attendance Write & Session Counter Synchronization in $transaction
    const { record, presentCount } = await prisma.$transaction(async (tx) => {
      const activeClaim = await tx.trainingSession.updateMany({
        where: { id: session.id, status: 'ACTIVE' },
        data: { status: 'ACTIVE' },
      });
      if (activeClaim.count !== 1) throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });

      let transactionRole = req.user!.role;
      if (biometricProof?.verificationBinding) {
        const currentOperator = await tx.user.findUnique({
          where: { id: req.user!.id }, select: { id: true, fullName: true, role: true, status: true },
        });
        if (!currentOperator || currentOperator.status !== 'ACTIVE'
          || !['SENIOR', 'PLATOON_SENIOR'].includes(currentOperator.role)) {
          throw Object.assign(new Error('BIOMETRIC_OPERATOR_UNAUTHORIZED'), { code: 'BIOMETRIC_OPERATOR_UNAUTHORIZED' });
        }
        transactionRole = currentOperator.role;
        verifiedBy = `${currentOperator.fullName} (${currentOperator.role})`;
      }
      const txScope = await getAttendanceSessionAccessScope(transactionRole, req.user!.id, tx);
      const committedSession = await tx.trainingSession.findFirst({
        where: { id: session.id, status: 'ACTIVE', ...txScope.where },
        select: { id: true, date: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true, targetPlatoon: true },
      });
      if (!committedSession) throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      if (biometricProof && (committedSession.activeOperatorId !== req.user!.id
        || committedSession.operatorLeaseToken !== biometricProof.leaseToken
        || !committedSession.operatorLockExpiresAt
        || committedSession.operatorLockExpiresAt <= new Date())) {
        throw Object.assign(new Error('STALE_OPERATOR_LEASE'), { code: 'STALE_OPERATOR_LEASE' });
      }
      if (!(await drillInstructorMayAccessTarget(transactionRole, req.user!.id, committedSession.targetPlatoon, tx))) {
        throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      }

      const committedCadet = await tx.user.findFirst({
        where: {
          id: eligibleCadet.id,
          role: 'CADET',
          status: biometricProof?.requiredCadetStatus ? biometricProof.requiredCadetStatus : { in: ['APPROVED', 'ACTIVE'] },
          ...(committedSession.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(committedSession.targetPlatoon)
            ? { platoonName: committedSession.targetPlatoon }
            : {}),
        },
        select: { id: true, fullName: true, regimentalNumber: true, phone: true },
      });
      if (!committedCadet || !attendanceCadetInScope(txScope.authorizedCadetIds, committedCadet.id)) {
        throw Object.assign(new Error('NOT_ELIGIBLE'), { code: 'NOT_ELIGIBLE' });
      }

      if (biometricProof?.verificationBinding) {
        const sessionDateStart = new Date(committedSession.date);
        sessionDateStart.setUTCHours(0, 0, 0, 0);
        const sessionDateEnd = new Date(committedSession.date);
        sessionDateEnd.setUTCHours(23, 59, 59, 999);
        const approvedLeave = await tx.leave.findFirst({
          where: { cadetId: committedCadet.id, status: 'APPROVED', startDate: { lte: sessionDateEnd }, endDate: { gte: sessionDateStart } },
          select: { id: true },
        });
        if (approvedLeave) throw Object.assign(new Error('APPROVED_LEAVE'), { code: 'APPROVED_LEAVE' });
      }

      // Consent/enrollment may be withdrawn while the local face service is
      // evaluating frames. Lock the subject and lifecycle rows using the same
      // order as every grant, withdrawal, and enrollment mutation. A revocation
      // that acquires these locks first is observed here; one that arrives
      // later waits until this attendance transaction commits.
      if (biometricProof) {
        const binding = biometricProof.verificationBinding;
        if (!(await lockBiometricSubjectLifecycle(tx, committedCadet.id))) {
          throw Object.assign(new Error('BIOMETRIC_SUBJECT_NOT_FOUND'), { code: 'BIOMETRIC_SUBJECT_NOT_FOUND' });
        }
        const currentEnrollment = await tx.biometricEnrollment.findFirst({
          where: {
            ...(binding ? { id: binding.enrollmentId, consentGrantId: binding.consentGrantId } : {}),
            cadetId: committedCadet.id,
            status: 'ENROLLED',
            revokedAt: null,
            consent: { is: {
              ...(binding ? { id: binding.consentGrantId, subjectCadetId: binding.cadetId } : {}),
              ...(binding?.policyVersion ? { policyVersion: binding.policyVersion } : {}),
              ...(binding?.policyTextHash ? { policyTextHash: binding.policyTextHash } : {}),
              purpose: binding?.purpose || 'ATTENDANCE_1_TO_1', providerType: 'SUBJECT', revokedAt: null,
            } },
          },
          select: { id: true, cadetId: true, consentGrantId: true, encryptedTemplate: true, providerId: true },
        });
        if (!currentEnrollment || (binding && !matchesBiometricVerificationBinding(binding, currentEnrollment))) {
          throw Object.assign(new Error('BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED'), {
            code: 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED',
          });
        }
      }

      const currentRecord = await tx.trainingAttendance.findUnique({
        where: { sessionId_cadetId: { sessionId: session.id, cadetId: committedCadet.id } },
        select: { status: true },
      });
      if (status === 'PRESENT' && (currentRecord?.status === 'PRESENT' || currentRecord?.status === 'MANUAL_PRESENT')) {
        throw Object.assign(new Error('ALREADY_MARKED'), { code: 'ALREADY_MARKED' });
      }
      if (currentRecord && currentRecord.status !== status && correctionReason.length < 8) {
        throw Object.assign(new Error('CORRECTION_REASON_REQUIRED'), { code: 'CORRECTION_REASON_REQUIRED' });
      }

      const biometricAttempt = biometricProof ? await tx.biometricVerificationAttempt.create({
        data: {
          sessionId: session.id,
          operatorId: req.user!.id,
          matchedCadetId: committedCadet.id,
          outcome: 'VERIFIED_PRESENT',
          livenessOutcome: biometricProof.livenessOutcome,
          confidenceScore: biometricProof.confidenceScore,
          providerId: biometricProof.providerId,
        },
        select: { id: true },
      }) : null;

      const attendanceCreateData = {
          sessionId: session.id,
          cadetId: committedCadet.id,
          status,
          verificationMethod: biometricProof ? 'BIOMETRIC_PROVIDER' : 'MANUAL_AUDITED',
          verificationStatus: 'VERIFIED',
          confidenceScore: biometricProof?.confidenceScore,
          verificationAttemptId: biometricAttempt?.id,
          verifiedBy,
          createdAt: now,
        };
      const attendanceUpdateData = {
          status,
          verificationMethod: biometricProof ? 'BIOMETRIC_PROVIDER' : 'MANUAL_AUDITED',
          verificationStatus: 'VERIFIED',
          confidenceScore: biometricProof?.confidenceScore,
          verificationAttemptId: biometricAttempt?.id,
          verifiedBy,
          ...(currentRecord && currentRecord.status !== status ? { correctionReason } : {}),
        };
      const attendanceInclude = {
          cadet: { select: { id: true, fullName: true, regimentalNumber: true, phone: true } },
        };
      // Verification-based biometric scans are create-only after the duplicate
      // precheck. The unique session/cadet constraint arbitrates simultaneous
      // requests; never turn a competing scan into an implicit attendance update.
      const record = biometricProof?.verificationBinding
        ? await tx.trainingAttendance.create({ data: attendanceCreateData, include: attendanceInclude })
        : await tx.trainingAttendance.upsert({
          where: { sessionId_cadetId: { sessionId: session.id, cadetId: committedCadet.id } },
          create: attendanceCreateData,
          update: attendanceUpdateData,
          include: attendanceInclude,
        });

      const presentCount = await tx.trainingAttendance.count({
        where: {
          sessionId: session.id,
          status: { in: ['PRESENT', 'MANUAL_PRESENT'] },
        },
      });

      const visiblePresentCount = txScope.authorizedCadetIds === null
        ? presentCount
        : await tx.trainingAttendance.count({
          where: { sessionId: session.id, status: { in: ['PRESENT', 'MANUAL_PRESENT'] }, cadetId: { in: txScope.authorizedCadetIds ?? [] } },
        });

      const counterUpdate = await tx.trainingSession.updateMany({
        where: {
          id: session.id,
          status: 'ACTIVE',
          ...(biometricProof ? {
            activeOperatorId: req.user!.id,
            operatorLeaseToken: biometricProof.leaseToken,
            operatorLockExpiresAt: { gt: new Date() },
          } : {}),
        },
        data: { presentCount },
      });
      if (counterUpdate.count !== 1) throw Object.assign(
        new Error(biometricProof ? 'STALE_OPERATOR_LEASE' : 'SESSION_NOT_ACTIVE'),
        { code: biometricProof ? 'STALE_OPERATOR_LEASE' : 'SESSION_NOT_ACTIVE' },
      );

      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: status === 'PRESENT' ? 'ATTENDANCE_MARKED_PRESENT' : 'ATTENDANCE_STATUS_UPDATED',
          targetType: 'TrainingAttendance',
          targetId: record.id,
          details: JSON.stringify({ cadetId: committedCadet.id, sessionId: session.id, status, method: biometricProof ? 'BIOMETRIC_PROVIDER' : 'MANUAL_AUDITED' }),
        },
      });

      return { record, presentCount: visiblePresentCount };
    });

    // 7. Post-commit notification side effects (audit is part of the transaction).
    const dateFormatted = session.date ? new Date(session.date).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' }) : now.toLocaleDateString();
    const timeFormatted = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

    if (status === 'PRESENT') {
      triggerPresentAttendanceNotifications({
        attendanceId: record.id,
        sessionId: session.id,
        cadet: {
          id: eligibleCadet.id,
          fullName: eligibleCadet.fullName,
          phone: eligibleCadet.phone,
          regimentalNumber: eligibleCadet.regimentalNumber,
        },
        activityName: session.activity || session.title || 'Training Parade',
        dateStr: dateFormatted,
        timeStr: timeFormatted,
      }).catch((err) => console.error('[MARK ATTENDANCE NOTIFICATION ERROR]:', err));

    }

    res.json({
      success: true,
      message: `Attendance marked as ${status} for ${record.cadet.fullName}`,
      record,
      presentCount,
      notifications: status === 'PRESENT' ? { sms: 'QUEUED', whatsapp: 'QUEUED' } : undefined,
    });
  } catch (error: any) {
    if (error?.code === 'STALE_OPERATOR_LEASE') {
      res.status(409).json({ success: false, code: 'STALE_OPERATOR_LEASE', message: 'Scanner control expired or was superseded. Re-acquire scanner control.' });
      return;
    }
    if (error?.code === 'SESSION_NOT_ACTIVE') {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: 'Session changed while recording attendance. Refresh before retrying.' });
      return;
    }
    if (error?.code === 'SESSION_NOT_VISIBLE') {
      res.status(404).json({ success: false, code: 'SESSION_NOT_VISIBLE', message: 'Attendance session is no longer in your authorized scope.' });
      return;
    }
    if (error?.code === 'NOT_ELIGIBLE') {
      res.status(403).json({ success: false, code: 'NOT_ELIGIBLE', message: 'Cadet is outside your current attendance scope.' });
      return;
    }
    if (error?.code === 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED') {
      res.status(409).json({
        success: false,
        code: 'BIOMETRIC_CONSENT_OR_ENROLLMENT_REVOKED',
        message: 'Biometric consent or enrollment is no longer active. No attendance was recorded.',
      });
      return;
    }
    if (error?.code === 'BIOMETRIC_SUBJECT_NOT_FOUND') {
      res.status(404).json({ success: false, code: 'BIOMETRIC_SUBJECT_NOT_FOUND', message: 'Cadet is no longer available for biometric attendance.' });
      return;
    }
    if (error?.code === 'P2034' && trustedBiometricWrites.has(req)) {
      res.status(409).json({ success: false, code: 'BIOMETRIC_LIFECYCLE_CONFLICT', message: 'Biometric consent or enrollment changed concurrently. No attendance was recorded; verify again.' });
      return;
    }
    if (error?.code === 'BIOMETRIC_OPERATOR_UNAUTHORIZED') {
      res.status(403).json({ success: false, code: 'BIOMETRIC_OPERATOR_UNAUTHORIZED', message: 'Your current account is not authorized to operate biometric attendance.' });
      return;
    }
    if (error?.code === 'APPROVED_LEAVE') {
      res.status(409).json({ success: false, code: 'APPROVED_LEAVE', message: 'The selected cadet has approved leave for this session.' });
      return;
    }
    if (error?.code === 'CORRECTION_REASON_REQUIRED') {
      res.status(400).json({ success: false, code: 'CORRECTION_REASON_REQUIRED', message: 'A correction reason of at least 8 characters is required.' });
      return;
    }
    if (error?.code === 'ALREADY_MARKED') {
      res.status(409).json({ success: false, code: 'ALREADY_MARKED', duplicate: true, message: 'Cadet is already recorded present for this session.' });
      return;
    }
    if (error?.code === 'P2002' || error?.message?.includes('Unique constraint')) {
      res.status(409).json({
        success: false,
        code: 'ALREADY_MARKED',
        duplicate: true,
        message: 'Attendance record was marked concurrently by another request.',
      });
      return;
    }
    console.error('markAttendance error:', error);
    res.status(500).json({ success: false, message: 'Failed to mark attendance' });
  }
};

/** Pause or resume a session without changing its attendance data. */
export const setAttendanceSessionPaused = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized to control this attendance session.' }); return;
    }
    if (typeof req.body?.paused !== 'boolean') {
      res.status(400).json({ success: false, message: 'A boolean paused value is required.' }); return;
    }
    const sessionId = String(req.params.sessionId || '');
    const desiredStatus = req.body?.paused === true ? 'PAUSED' : 'ACTIVE';
    const expectedStatus = desiredStatus === 'PAUSED' ? 'ACTIVE' : 'PAUSED';
    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.trainingSession.findUnique({
        where: { id: sessionId },
        select: { id: true, status: true, targetPlatoon: true },
      });
      if (!session || !(await mayAccessAttendanceSession(req.user!.role, req.user!.id, session, tx))) {
        throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      }
      const changed = await tx.trainingSession.updateMany({
        where: { id: session.id, status: expectedStatus },
        data: {
          status: desiredStatus,
          ...(desiredStatus === 'PAUSED' ? {
            pausedAt: new Date(), activeOperatorId: null, operatorLeaseToken: null,
            operatorLockedAt: null, operatorLockExpiresAt: null,
          } : { pausedAt: null }),
        },
      });
      if (changed.count !== 1) throw Object.assign(new Error('SESSION_STATE_CHANGED'), { code: 'SESSION_STATE_CHANGED' });
      const updated = await tx.trainingSession.findUnique({ where: { id: session.id } });
      await tx.auditLog.create({ data: {
        actorId: req.user!.id,
        actorName: req.user!.fullName,
        action: desiredStatus === 'PAUSED' ? 'ATTENDANCE_SESSION_PAUSED' : 'ATTENDANCE_SESSION_RESUMED',
        targetType: 'TrainingSession',
        targetId: session.id,
        details: JSON.stringify({ sessionId: session.id, status: desiredStatus }),
      } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.json({ success: true, session: result, message: desiredStatus === 'PAUSED' ? 'Attendance session paused.' : 'Attendance session resumed.' });
  } catch (error: any) {
    if (error?.code === 'SESSION_NOT_VISIBLE') { res.status(404).json({ success: false, message: 'Attendance session not found.' }); return; }
    if (error?.code === 'SESSION_STATE_CHANGED' || error?.code === 'P2034') { res.status(409).json({ success: false, code: 'SESSION_STATE_CHANGED', message: 'The session state changed. Refresh and try again.' }); return; }
    console.error('setAttendanceSessionPaused error:', error);
    res.status(500).json({ success: false, message: 'Attendance session could not be updated.' });
  }
};

// 5. Get a cadet's own attendance history
export const getMyAttendanceHistory = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const records = await prisma.trainingAttendance.findMany({
      where: { cadetId: req.user.id },
      include: {
        session: {
          select: {
            id: true,
            title: true,
            activity: true,
            date: true,
            timing: true,
            location: true,
            targetPlatoon: true,
          },
        },
      },
      orderBy: { session: { date: 'desc' } },
    });

    const total = records.length;
    const present = records.filter((r) => r.status === 'PRESENT').length;
    const absent = records.filter((r) => r.status === 'ABSENT').length;
    const excused = records.filter((r) => r.status === 'EXCUSED').length;
    const percentage = total > 0 ? Math.round((present / total) * 100) : 0;

    res.json({
      success: true,
      stats: { total, present, absent, excused, percentage },
      records,
    });
  } catch (error) {
    console.error('getMyAttendanceHistory error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve attendance history' });
  }
};

// 6. Get attendance summary for a platoon / all cadets (Admin / Platoon Senior)
export const getAttendanceSummary = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const cadetWhereClause: any = { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } };

    // Scope summary to authorized cadets for SENIOR role
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    if (authorizedIds !== null) {
      cadetWhereClause.id = { in: authorizedIds };
    }

    const cadets = await prisma.user.findMany({
      where: cadetWhereClause,
      select: {
        id: true,
        fullName: true,
        regimentalNumber: true,
        platoonName: true,
        year: true,
        branch: true,
        trainingAttendances: {
          select: { status: true },
        },
      },
      orderBy: { fullName: 'asc' },
    });

    const summary = cadets.map((c) => {
      const total = c.trainingAttendances.length;
      const present = c.trainingAttendances.filter((a) => a.status === 'PRESENT').length;
      const absent = c.trainingAttendances.filter((a) => a.status === 'ABSENT').length;
      const excused = c.trainingAttendances.filter((a) => a.status === 'EXCUSED').length;
      const percentage = total > 0 ? Math.round((present / total) * 100) : 0;

      return {
        id: c.id,
        fullName: c.fullName,
        regimentalNumber: c.regimentalNumber,
        platoonName: c.platoonName,
        year: c.year,
        branch: c.branch,
        stats: { total, present, absent, excused, percentage },
      };
    });

    res.json({ success: true, count: summary.length, summary });
  } catch (error) {
    console.error('getAttendanceSummary error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve attendance summary' });
  }
};

// 7. Bulk Import Attendance from Google Sheets / CSV
export const bulkImportAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const { sessionId, records } = req.body;

    if (!sessionId || !Array.isArray(records) || records.length === 0 || records.length > 500) {
      res.status(400).json({ success: false, message: 'Session ID and valid records list are required' });
      return;
    }

    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      select: { id: true, date: true, status: true },
    });
    if (!session) {
      res.status(404).json({ success: false, message: 'Parade training session not found' });
      return;
    }
    if (session.status === 'CLOSED') {
      res.status(409).json({ success: false, message: 'Attendance session is closed.' });
      return;
    }

    const authorizedIds = sessionScope.authorizedCadetIds;
    const seenCadetIds = new Set<string>();

    let successCount = 0;
    const errors: string[] = [];

    for (const item of records) {
      if (!item || typeof item !== 'object') {
        errors.push('A record is malformed.');
        continue;
      }
      const identifier = item.regimentalNumber || item.collegeRollNumber || item.identifier;
      if (!identifier) continue;

      const cadet = await prisma.user.findFirst({
        where: {
          role: 'CADET',
          status: { in: ['APPROVED', 'ACTIVE'] },
          OR: [
            { regimentalNumber: { equals: String(identifier).trim(), mode: 'insensitive' } },
            { collegeRollNumber: { equals: String(identifier).trim(), mode: 'insensitive' } },
          ],
        },
      });

      if (!cadet) {
        errors.push('A cadet record was not found or is not active.');
        continue;
      }

      if (!attendanceCadetInScope(authorizedIds, cadet.id)) {
        errors.push('A cadet is outside your authorized attendance scope.');
        continue;
      }
      if (seenCadetIds.has(cadet.id)) {
        errors.push('Duplicate cadet in the import was skipped.');
        continue;
      }
      seenCadetIds.add(cadet.id);

      const rawStatus = String(item.status || 'PRESENT').toUpperCase();
      if (!['PRESENT', 'ABSENT', 'EXCUSED'].includes(rawStatus)) {
        errors.push('An attendance status is invalid.');
        continue;
      }
      const status = rawStatus;

      if (status === 'PRESENT') {
        const dayStart = new Date(session.date);
        dayStart.setUTCHours(0, 0, 0, 0);
        const dayEnd = new Date(session.date);
        dayEnd.setUTCHours(23, 59, 59, 999);
        const leave = await prisma.leave.findFirst({ where: { cadetId: cadet.id, status: 'APPROVED', startDate: { lte: dayEnd }, endDate: { gte: dayStart } }, select: { id: true } });
        if (leave) {
          errors.push('A cadet on approved leave cannot be marked present.');
          continue;
        }
      }

      await prisma.trainingAttendance.upsert({
        where: {
          sessionId_cadetId: {
            sessionId: session.id,
            cadetId: cadet.id,
          },
        },
        create: {
          sessionId: session.id,
          cadetId: cadet.id,
          status,
          verifiedBy: `SHEET_IMPORT (${req.user.fullName || 'Officer'})`,
        },
        update: {
          status,
          verifiedBy: `SHEET_IMPORT (${req.user.fullName || 'Officer'})`,
        },
      });

      successCount++;
    }

    res.json({
      success: true,
      message: `Successfully processed ${successCount} attendance records from Google Sheet / CSV.`,
      successCount,
      errorsCount: errors.length,
      errors: errors.slice(0, 10),
    });
  } catch (error) {
    console.error('bulkImportAttendance error:', error);
    res.status(500).json({ success: false, message: 'Failed to bulk import attendance' });
  }
};

// ============================================================
// PHASE 11: LIVE FACE ATTENDANCE & BIOMETRIC VERIFICATION
// ============================================================

// 7b. Issue Single-Use Verification Challenge Token
// Required before every face verification request — prevents replay, forgery, and cross-session attacks.
export const issueVerificationChallenge = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance for biometric verification.' });
    return;
  }
  rejectUnclearedBiometricOperation(res);
};

// 8. Live Face Verification & Instant Cadet Identification
export const verifyFaceAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized: Insufficient role clearance for biometric verification.' });
    return;
  }
  // Never accept browser descriptors, quality scores, liveness claims or mock
  // evidence in an application attendance path.
  rejectUnclearedBiometricOperation(res);
};

// 9. End Attendance Session & Reconcile Absent List
export const endAttendanceSession = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized: Only Platoon Seniors and Seniors can end sessions.' });
      return;
    }

    const { sessionId } = req.params;

    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      include: {
        attendance: true,
      },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, session.targetPlatoon))) {
      res.status(403).json({ success: false, message: 'Attendance session is outside your assigned platoon scope.' });
      return;
    }

    if (req.user.role !== 'ADMIN_ANO' && session.conductedBy !== req.user.id) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    const endTime = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    // Reuse the same server-side muster calculation used when the session was created.
    const eligibleCadets = await getEligibleCadetsForMuster(session.creatorRole, session.conductedBy, session.targetPlatoon || 'Unit Contingent', session.date);

    // Determine who was marked PRESENT
    const presentCadetIds = new Set(
      session.attendance.filter((a) => a.status === 'PRESENT').map((a) => a.cadetId)
    );

    const absentCadetsList: any[] = [];
    const absentNotificationJobs: Array<{ attendanceId: string; cadet: { id: string; fullName: string; phone: string | null; regimentalNumber: string }; activityName: string; dateStr: string; timeStr: string }> = [];
    const absentCandidates: Array<{ cadet: typeof eligibleCadets[number]; leave: any; status: 'ABSENT' | 'EXCUSED'; method: 'NO_ATTENDANCE' | 'APPROVED_LEAVE'; reason: string }> = [];
    const sessionDateStart = new Date(session.date);
    sessionDateStart.setHours(0, 0, 0, 0);
    const sessionDateEnd = new Date(session.date);
    sessionDateEnd.setHours(23, 59, 59, 999);
    const sessionDateFormatted = new Date(session.date).toLocaleDateString('en-US', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    let unexcusedCount = 0;
    let excusedCount = 0;

    // Reconcile unverified cadets
    for (const cadet of eligibleCadets) {
      if (!presentCadetIds.has(cadet.id)) {
        // Check for approved leave
        const leave = await prisma.leave.findFirst({
          where: {
            cadetId: cadet.id,
            status: 'APPROVED',
            startDate: { lte: sessionDateEnd },
            endDate: { gte: sessionDateStart },
          },
        });

        const status = leave ? 'EXCUSED' : 'ABSENT';
        const method = leave ? 'APPROVED_LEAVE' : 'NO_ATTENDANCE';
        const reason = leave ? `Approved Leave: ${leave.reason}` : 'Unexcused Absence';

        if (leave) {
          excusedCount++;
        } else {
          unexcusedCount++;
        }

        absentCandidates.push({ cadet, leave, status, method, reason });

        absentCadetsList.push({
          id: cadet.id,
          fullName: cadet.fullName,
          regimentalNumber: cadet.regimentalNumber,
          platoonName: cadet.platoonName,
          statusCategory: leave ? 'Absent — Approved Leave' : 'Absent — No Attendance',
          reason,
          hasLeave: !!leave,
          smsStatus: leave ? 'EXEMPT (APPROVED LEAVE)' : (cadet.phone ? 'QUEUED' : 'FAILED (NO PHONE)'),
          whatsappStatus: leave ? 'EXEMPT (APPROVED LEAVE)' : (cadet.phone ? 'QUEUED' : 'FAILED (NO PHONE)'),
          maskedPhone: maskPhoneNumber(cadet.phone || ''),
        });
      }
    }

    const finalPresentCount = presentCadetIds.size;
    const finalAbsentCount = absentCadetsList.length;

    const updatedSession = await prisma.$transaction(async (tx) => {
      for (const candidate of absentCandidates) {
        const absentRecord = await tx.trainingAttendance.upsert({
          where: { sessionId_cadetId: { sessionId: session.id, cadetId: candidate.cadet.id } },
          create: {
            sessionId: session.id,
            cadetId: candidate.cadet.id,
            status: candidate.status,
            verificationMethod: candidate.method,
            verificationStatus: 'FAILED',
            verifiedBy: `SESSION_RECONCILER (${req.user!.fullName})`,
          },
          update: {
            status: candidate.status,
            verificationMethod: candidate.method,
            verificationStatus: 'FAILED',
            verifiedBy: `SESSION_RECONCILER (${req.user!.fullName})`,
          },
        });
        if (!candidate.leave) {
          absentNotificationJobs.push({
            attendanceId: absentRecord.id,
            cadet: { id: candidate.cadet.id, fullName: candidate.cadet.fullName, phone: candidate.cadet.phone, regimentalNumber: candidate.cadet.regimentalNumber },
            activityName: session.activity || session.title || 'Training Parade',
            dateStr: sessionDateFormatted,
            timeStr: endTime,
          });
        }
      }
      const updated = await tx.trainingSession.update({
        where: { id: session.id },
        data: {
          status: 'CLOSED',
          endTime,
          pausedAt: null,
          activeOperatorId: null,
          operatorLeaseToken: null,
          operatorLockedAt: null,
          operatorLockExpiresAt: null,
          presentCount: finalPresentCount,
          absentCount: finalAbsentCount,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_SESSION_FINALIZED',
          targetType: 'TrainingSession',
          targetId: session.id,
          details: `Finalized session ${session.id} (${session.title}). Expected=${eligibleCadets.length}, Present=${finalPresentCount}, Absent=${finalAbsentCount} (${unexcusedCount} unexcused, ${excusedCount} approved leave). Queued ${unexcusedCount} Absent SMS and ${unexcusedCount} Absent WhatsApp notifications.`,
        },
      });
      return updated;
    });

    for (const job of absentNotificationJobs) {
      triggerAbsentAttendanceNotifications({
        attendanceId: job.attendanceId,
        sessionId: session.id,
        cadet: job.cadet,
        activityName: job.activityName,
        dateStr: job.dateStr,
        timeStr: job.timeStr,
      })
        .catch((err) => console.error('[ABSENT NOTIFICATION TRIGGER ERROR]:', err));
    }

    res.json({
      success: true,
      message: 'Attendance Session Closed',
      session: updatedSession,
      summary: {
        expected: eligibleCadets.length,
        present: finalPresentCount,
        absent: finalAbsentCount,
        unexcusedCount,
        excusedCount,
        absentNotifications: {
          smsQueued: unexcusedCount,
          whatsappQueued: unexcusedCount,
        },
      },
      absentCadets: absentCadetsList,
    });
  } catch (error) {
    console.error('endAttendanceSession error:', error);
    res.status(500).json({ success: false, message: 'Failed to end attendance session' });
  }
};

// 10. Get Absent List for a Session
export const getSessionAbsentList = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    const { sessionId } = req.params;
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);

    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      include: {
        attendance: {
          include: {
            cadet: {
              select: {
                id: true,
                fullName: true,
                regimentalNumber: true,
                collegeRollNumber: true,
                platoonName: true,
              },
            },
          },
        },
      },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }

    const authorizedIds = sessionScope.authorizedCadetIds;
    const visibleAttendance = authorizedIds === null
      ? session.attendance
      : session.attendance.filter((record) => authorizedIds.includes(record.cadetId));
    const absentRecords = visibleAttendance.filter(
      (a) => a.status === 'ABSENT' || a.status === 'EXCUSED'
    );

    res.json({
      success: true,
      sessionTitle: session.title,
      date: session.date,
      status: session.status,
      absentCount: absentRecords.length,
      absents: absentRecords.map((a) => ({
        id: a.cadet.id,
        fullName: a.cadet.fullName,
        regimentalNumber: a.cadet.regimentalNumber,
        collegeRollNumber: a.cadet.collegeRollNumber,
        platoonName: a.cadet.platoonName,
        status: a.status,
        statusLabel: a.verificationMethod === 'APPROVED_LEAVE' ? 'Absent — Approved Leave' : 'Absent — No Attendance',
        verificationMethod: a.verificationMethod,
      })),
    });
  } catch (error) {
    console.error('getSessionAbsentList error:', error);
    res.status(500).json({ success: false, message: 'Failed to get absent list' });
  }
};

// 11. Biometric Enrollment is fail-closed until institutional approval and a
// trusted server-side capture/consent flow are implemented. Client-supplied
// descriptors, quality scores, and consent assertions are never persisted.
export const enrollBiometricTemplate = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized: Insufficient enrollment privileges.' });
    return;
  }
  res.status(503).json({
    success: false,
    code: 'BIOMETRIC_ENROLLMENT_DISABLED',
    message: 'Biometric enrollment is unavailable pending institutional approval and technical clearance.',
  });
};

export const revokeBiometricConsent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required.' }); return; }
    const cadetId = String(req.params.cadetId || '');
    if (!cadetId) { res.status(400).json({ success: false, message: 'Cadet ID is required.' }); return; }
    if (req.user.role === 'CADET' && req.user.id !== cadetId) {
      res.status(403).json({ success: false, message: 'You may revoke only your own biometric consent.' }); return;
    }
    if (!['CADET', 'ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized biometric access.' }); return;
    }
    if (req.user.role !== 'CADET') {
      const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
      if (!attendanceCadetInScope(authorizedIds, cadetId)) {
        res.status(403).json({ success: false, message: 'Cadet is outside your authorized scope.' }); return;
      }
    }
    const result = await prisma.$transaction(async (tx) => {
      const now = new Date();
      if (!(await lockBiometricSubjectLifecycle(tx, cadetId))) {
        throw Object.assign(new Error('BIOMETRIC_SUBJECT_NOT_FOUND'), { code: 'BIOMETRIC_SUBJECT_NOT_FOUND' });
      }
      const revokedConsents = await tx.biometricConsent.updateMany({
        where: { subjectCadetId: cadetId, purpose: 'ATTENDANCE_1_TO_1', revokedAt: null },
        data: { revokedAt: now, revokedByUserId: req.user!.id, revocationReason: 'Biometric enrollment revoked by authorized subject or staff operator' },
      });
      await tx.biometricEnrollment.updateMany({
        where: { cadetId },
        data: { status: 'REVOKED', encryptedTemplate: null, revokedAt: now },
      });
      const deleted = await tx.biometricTemplate.deleteMany({ where: { cadetId } });
      await tx.auditLog.create({ data: {
        actorId: req.user!.id, actorName: req.user!.fullName,
        action: 'BIOMETRIC_CONSENT_REVOKED', targetType: 'BIOMETRIC_TEMPLATE', targetId: cadetId,
        details: JSON.stringify({ deletedTemplateCount: deleted.count, revokedConsentCount: revokedConsents.count, revokedAt: now.toISOString(), purpose: 'ATTENDANCE_1_TO_1' }),
      } });
      return deleted;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.json({ success: true, deleted: result.count === 1, message: 'Biometric consent revocation recorded.' });
  } catch (error) {
    if ((error as any)?.code === 'P2034') { res.status(409).json({ success: false, code: 'BIOMETRIC_WITHDRAWAL_CONFLICT', message: 'Biometric state changed concurrently. Refresh status and retry.' }); return; }
    if ((error as any)?.code === 'BIOMETRIC_SUBJECT_NOT_FOUND') { res.status(404).json({ success: false, code: 'BIOMETRIC_SUBJECT_NOT_FOUND', message: 'Cadet not found.' }); return; }
    console.error('revokeBiometricConsent error:', error);
    res.status(500).json({ success: false, message: 'Biometric consent could not be revoked.' });
  }
};

// 12. Get Biometric Enrollment Roster Status
export const getBiometricEnrollmentRoster = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized biometric access.' });
    return;
  }
  rejectUnclearedBiometricOperation(res);
};

// 13. Pre-load Eligible Biometrics for Active Attendance Session (Section 9 Requirement)
/**
 * Non-biometric roster used by the audited manual attendance fallback. This
 * endpoint deliberately never selects or serializes biometric templates.
 */
export const getSessionEligibleCadets = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized attendance roster access.' });
      return;
    }

    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(req.params.sessionId), ...sessionScope.where },
      select: { id: true, targetPlatoon: true, date: true, status: true },
    });
    if (!session) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }
    if (!(await drillInstructorMayAccessTarget(req.user.role, req.user.id, session.targetPlatoon))) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }
    if (session.status !== 'ACTIVE') {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: 'This attendance session is not active.' });
      return;
    }

    const dayStart = new Date(session.date);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayEnd = new Date(session.date);
    dayEnd.setUTCHours(23, 59, 59, 999);
    const where: any = {
      role: 'CADET',
      status: { in: ['APPROVED', 'ACTIVE'] },
      leaves: { none: { status: 'APPROVED', startDate: { lte: dayEnd }, endDate: { gte: dayStart } } },
    };
    if (session.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(session.targetPlatoon)) {
      where.platoonName = session.targetPlatoon;
    }
    const authorizedIds = sessionScope.authorizedCadetIds;
    if (authorizedIds !== null) where.id = { in: authorizedIds };

    const cadets = await prisma.user.findMany({
      where,
      select: {
        id: true,
        fullName: true,
        regimentalNumber: true,
        collegeRollNumber: true,
        platoonName: true,
        trainingAttendances: { where: { sessionId: session.id }, select: { status: true } },
      },
      orderBy: { fullName: 'asc' },
    });
    res.json({
      success: true,
      sessionId: session.id,
      totalEligible: cadets.length,
      cadets: cadets.map(({ trainingAttendances, ...cadet }) => ({
        ...cadet,
        attendanceStatus: trainingAttendances[0]?.status || null,
      })),
    });
  } catch (error) {
    console.error('getSessionEligibleCadets error:', error);
    res.status(500).json({ success: false, message: 'Failed to load the manual attendance roster.' });
  }
};

export const getEligibleBiometrics = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized biometric access.' });
    return;
  }
  rejectUnclearedBiometricOperation(res);
};

// 14. Get Notification Delivery Ledger for a Session
export const getSessionNotificationsLedger = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }
    const { sessionId } = req.params;
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      select: { id: true, targetPlatoon: true },
    });
    if (!session) {
      res.status(404).json({ success: false, message: 'Attendance session not found.' });
      return;
    }
    const ledger = await getSessionNotificationAuditLedger(session.id, sessionScope.authorizedCadetIds, session.targetPlatoon);
    res.json({
      success: true,
      sessionId,
      count: ledger.length,
      notifications: ledger,
    });
  } catch (error) {
    console.error('getSessionNotificationsLedger error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve notification audit ledger' });
  }
};

// ============================================================
// 15. Real-Time Live Counter Stats (Expected / Present / Remaining)
// Called on: initial modal open, periodic polling, page refresh recovery
// ============================================================
export const getSessionLiveStats = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const { sessionId } = req.params;
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);

    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      select: { id: true, expectedCount: true, status: true, targetPlatoon: true, date: true },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    // Always re-count from attendance records — DB is the single source of truth
    const authorizedIds = sessionScope.authorizedCadetIds;
    const livePresent = await prisma.trainingAttendance.count({
      where: { sessionId: session.id, status: 'PRESENT', ...(authorizedIds === null ? {} : { cadetId: { in: authorizedIds } }) },
    });

    let liveExpected = authorizedIds === null
      ? session.expectedCount
      : (await getEligibleCadetsForMuster(req.user.role, req.user.id, session.targetPlatoon || 'Unit Contingent', session.date)).length;
    if (authorizedIds === null && liveExpected === 0) {
      const activeCadetCount = await prisma.user.count({
        where: { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
      });
      if (activeCadetCount > 0) {
        liveExpected = activeCadetCount;
      }
    }
    const liveRemaining = Math.max(0, liveExpected - livePresent);

    res.json({
      success: true,
      sessionId: session.id,
      sessionStatus: session.status,
      stats: {
        expected: liveExpected,
        present: livePresent,
        remaining: liveRemaining,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('getSessionLiveStats error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve live session stats' });
  }
};
