import { Response } from 'express';
import { prisma } from '../db';
import { AuthRequest } from '../middleware/auth.middleware';
import { resolvePlatoonSeniorScope } from '../services/cadetLifecycle.service';
import { attendanceCadetInScope } from '../services/attendanceScope';
import { aggregateAttendanceStatuses } from '../services/attendanceSessionControl.service';
import { assignedDrillPlatoonNames, drillInstructorCanAccessTarget } from '../services/drillInstructorScope';
import { nccCalendarDayBounds, nccCalendarTimestampBounds, normalizeNccDateOnly } from '../services/nccCalendarDate.service';
import {
  triggerPresentAttendanceNotifications,
  triggerAbsentAttendanceNotifications,
  enqueuePersistedAttendanceNotifications,
  getSessionNotificationAuditLedger,
  maskPhoneNumber,
} from '../services/attendanceNotification.service';
import { clearLocalGallery, isLocalBiometricVolunteerEnabled, isLocalScanDiagnosticsEnabled } from '../services/localFaceService.client';
import { appendLocalFaceMetrics, faceSeenToPresentMs } from '../services/localFaceMetrics.service';

type TrustedBiometricWrite = { cadetId: string; confidenceScore: number; providerId: string; livenessOutcome: string; leaseToken: string; firstFaceSeenAt?: number; localDiagnostics?: any[] };
const trustedBiometricWrites = new WeakMap<object, TrustedBiometricWrite>();

/** Small scanner confirmation payload: no phone, email, confidence score, or template material. */
export function toBiometricAttendanceConfirmation(record: any) {
  return {
    id: record.id,
    status: record.status,
    createdAt: record.createdAt,
    cadet: {
      fullName: record.cadet.fullName,
      regimentalNumber: record.cadet.regimentalNumber,
    },
  };
}

/** Server-only bridge into the canonical attendance writer; no HTTP body can set this proof. */
export async function recordVerifiedBiometricAttendance(req: AuthRequest, res: Response, proof: TrustedBiometricWrite): Promise<void> {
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

  // Ownership does not grant an exception to current assignment scope. A
  // scoped operator may see a session by assigned target platoon, or by
  // historical attendance for a cadet they are currently authorized to see.
  return {
    authorizedCadetIds,
    where: visibilityConditions.length ? { OR: visibilityConditions } : { id: { in: [] } },
  };
}

/** Recheck session visibility against the same role scope used by the list API. */
export async function mayAccessAttendanceSession(
  role: string,
  userId: string,
  session: { id: string },
  db: any = prisma,
): Promise<boolean> {
  if (role === 'ADMIN_ANO') return true;
  const scope = await getAttendanceSessionAccessScope(role, userId, db);
  if (scope.authorizedCadetIds === null) return true;
  const visibleSession = await db.trainingSession.findFirst({
    where: { id: session.id, ...scope.where },
    select: { id: true },
  });
  return Boolean(visibleSession);
}

export async function drillInstructorMayAccessTarget(role: string, userId: string, targetPlatoon?: string | null, db: any = prisma): Promise<boolean> {
  if (role !== 'DRILL_INSTRUCTOR') return true;
  const assignments = await db.drillInstructorAssignment.findMany({
    where: { drillInstructorId: userId },
    select: { platoon: { select: { name: true } } },
  });
  return drillInstructorCanAccessTarget(assignedDrillPlatoonNames(assignments), targetPlatoon);
}

type AttendanceCadet = { id: string; fullName: string; regimentalNumber: string; collegeRollNumber: string | null; platoonName: string | null; phone: string | null; wingCategory?: string | null; cadetCategory?: 'SW' | 'SD' | null };

/** Full active reporting roster in the session's current authorization scope. */
export async function getSessionReportingRoster(
  role: string,
  userId: string,
  targetPlatoon: string,
  date: Date,
  db: any = prisma,
): Promise<AttendanceCadet[]> {
  const whereClause: any = {
    role: 'CADET',
    status: { in: ['APPROVED', 'ACTIVE'] },
  };

  if (targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)) {
    whereClause.platoonName = targetPlatoon;
  }
  const authorizedIds = await getAuthorizedCadetIds(role, userId, db);
  if (authorizedIds !== null) whereClause.id = { in: authorizedIds };

  return db.user.findMany({
    where: whereClause,
    select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, phone: true, wingCategory: true, cadetCategory: true },
  });
}

/** Cadets in scope who may be manually marked PRESENT on the session date. */
export async function getEligibleCadetsForMuster(
  role: string,
  userId: string,
  targetPlatoon: string,
  date: Date,
  db: any = prisma,
): Promise<AttendanceCadet[]> {
  const sessionDate = nccCalendarDayBounds(date);
  const whereClause: any = {
    role: 'CADET',
    status: { in: ['APPROVED', 'ACTIVE'] },
    leaves: { none: { status: 'APPROVED', startDate: { lte: sessionDate.end }, endDate: { gte: sessionDate.start } } },
  };
  if (targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)) whereClause.platoonName = targetPlatoon;
  const authorizedIds = await getAuthorizedCadetIds(role, userId, db);
  if (authorizedIds !== null) whereClause.id = { in: authorizedIds };
  return db.user.findMany({
    where: whereClause,
    select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, phone: true },
  });
}

export async function getApprovedLeaveCadetIds(db: any, cadetIds: string[], date: Date): Promise<Set<string>> {
  if (!cadetIds.length) return new Set();
  const bounds = nccCalendarDayBounds(date);
  const leaves = await db.leave.findMany({
    where: {
      cadetId: { in: cadetIds }, status: 'APPROVED',
      startDate: { lte: bounds.end }, endDate: { gte: bounds.start },
    },
    select: { cadetId: true },
  });
  return new Set(leaves.map((leave: { cadetId: string }) => leave.cadetId));
}

export const previewAttendanceEligibility = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || !['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'You are not authorized to calculate attendance eligibility.' });
      return;
    }
    const { activity, date } = req.body;
    if (!String(activity || '').trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      res.status(400).json({ success: false, message: 'Select a training activity and valid parade date.' });
      return;
    }
    let sessionDate: Date;
    try { sessionDate = normalizeNccDateOnly(String(date)); } catch {
      res.status(400).json({ success: false, message: 'Select a valid parade date.' });
      return;
    }
    if (Number.isNaN(sessionDate.getTime())) {
      res.status(400).json({ success: false, message: 'Select a valid parade date.' });
      return;
    }
    // One unit fall-in is shared by Senior and Platoon Senior operators. Their
    // authenticated assignments restrict the roster; the client cannot split
    // the same activity into separate target-muster sessions.
    const effectivePlatoon = 'Unit Contingent';
    if (req.user.role === 'PLATOON_SENIOR') {
      const platoons = await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName);
      if (!platoons.length) {
        res.status(403).json({ success: false, message: 'No assigned platoon is available for this attendance session.' });
        return;
      }
    }
    const cadets = await getEligibleCadetsForMuster(req.user.role, req.user.id, effectivePlatoon, sessionDate);
    res.json({ success: true, expectedCount: cadets.length });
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

    // Session creation opens the manual attendance workflow. Scanner access has
    // a separate, narrower role guard on POST /sessions/:sessionId/start.
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO', 'DRILL_INSTRUCTOR'].includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: 'Unauthorized: Only Platoon Seniors and Seniors can start attendance sessions.',
      });
      return;
    }

    const { title, activity, timing, startTime, location, focus, date, notes } = req.body;

    if (!String(activity || '').trim() || !String(location || '').trim()) {
      res.status(400).json({ success: false, message: 'Training activity and location are required.' });
      return;
    }

    let sessionDate: Date;
    try { sessionDate = normalizeNccDateOnly(date ? String(date) : new Date()); } catch {
      res.status(400).json({ success: false, message: 'Select a valid parade date.' });
      return;
    }
    const effectivePlatoon = 'Unit Contingent';
    const effectiveTitle = title ? String(title).trim() : `${activity} — Parade Muster`;

    if (req.user.role === 'PLATOON_SENIOR') {
      const platoons = await resolvePlatoonSeniorScope(req.user.id, req.user.platoonName);
      if (!platoons.length) {
        res.status(403).json({ success: false, message: 'No assigned platoon is available for this attendance session.' });
        return;
      }
    }

    // Recalculate from authenticated role and current database state; never accept a client count.
    const eligibleCadets = await getEligibleCadetsForMuster(req.user.role, req.user.id, effectivePlatoon, sessionDate);
    const normalizedActivity = String(activity).trim();
    const sessionTimestampBounds = nccCalendarTimestampBounds(sessionDate);
    // Return the existing fall-in to an authorized second operator instead of
    // creating another session. This also recognizes legacy active rows which
    // predate the partial unique index. The database index arbitrates races.
    const existingCandidates = await prisma.trainingSession.findMany({
      where: {
        date: { gte: sessionTimestampBounds.start, lte: sessionTimestampBounds.end },
        status: { in: ['ACTIVE', 'PAUSED'] },
      },
      orderBy: { createdAt: 'asc' },
    });
    const existingSession = existingCandidates.find((candidate) => {
      return normalizeNccDateOnly(candidate.date).getTime() === sessionDate.getTime()
        && candidate.activity.trim().toLocaleLowerCase('en') === normalizedActivity.toLocaleLowerCase('en');
    });
    if (existingSession) {
      if (!await mayAccessAttendanceSession(req.user.role, req.user.id, existingSession)) {
        res.status(404).json({ success: false, message: 'No active attendance session is available in your authorized scope.' });
        return;
      }
      res.json({
        success: true,
        reused: true,
        message: `The existing ${existingSession.status.toLowerCase()} fall-in session is available to you.`,
        session: existingSession,
        expectedCount: eligibleCadets.length,
        eligibleCadets: eligibleCadets.map((c) => ({ id: c.id, fullName: c.fullName, regimentalNumber: c.regimentalNumber, platoonName: c.platoonName })),
      });
      return;
    }

    const session = await prisma.$transaction(async (tx) => {
      const created = await tx.trainingSession.create({
        data: {
          title: effectiveTitle,
          activity: normalizedActivity,
          timing: timing ? String(timing).trim() : '0600 - 0730 hrs',
          startTime: startTime ? String(startTime).trim() : '06:00',
          location: String(location).trim(),
          focus: focus ? String(focus).trim() : 'Manual attendance muster',
          conductedBy: req.user!.id,
          creatorRole: req.user!.role,
          targetPlatoon: effectivePlatoon,
          ...(notes && String(notes).trim() ? { notes: String(notes).trim().slice(0, 500) } : {}),
          status: 'ACTIVE',
          expectedCount: eligibleCadets.length,
          presentCount: 0,
          absentCount: 0,
          date: sessionDate,
        },
      });
      await tx.auditLog.create({ data: {
        actorId: req.user!.id,
        actorName: req.user!.fullName || req.user!.email,
        action: 'ATTENDANCE_SESSION_CREATED',
        targetType: 'TRAINING_SESSION',
        targetId: created.id,
        details: JSON.stringify({ activity: normalizedActivity, date: sessionDate.toISOString().slice(0, 10), targetPlatoon: effectivePlatoon }),
      } });
      return created;
    });

    // IMPORTANT: Per strict requirement, do NOT pre-mark cadets Present!
    // The session begins in ACTIVE state with 0 present records.
    // Present records are created only through authorized manual attendance.

    res.status(201).json({
      success: true,
      message: `Attendance session started. ${eligibleCadets.length} eligible cadets expected.`,
      session,
      expectedCount: eligibleCadets.length,
      eligibleCadets: eligibleCadets.map((c) => ({
        id: c.id,
        fullName: c.fullName,
        regimentalNumber: c.regimentalNumber,
        platoonName: c.platoonName,
      })),
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') {
      // A competing operator inserted the same active fall-in after our first
      // lookup. Return that row only if it is visible to this caller.
      try {
        const { activity, date } = req.body;
        const sessionDate = normalizeNccDateOnly(date ? String(date) : new Date());
        const sessionTimestampBounds = nccCalendarTimestampBounds(sessionDate);
        const effectivePlatoon = 'Unit Contingent';
        const candidates = await prisma.trainingSession.findMany({
          where: { date: { gte: sessionTimestampBounds.start, lte: sessionTimestampBounds.end }, status: { in: ['ACTIVE', 'PAUSED'] } },
          orderBy: { createdAt: 'asc' },
        });
        const session = candidates.find((candidate) => {
          return normalizeNccDateOnly(candidate.date).getTime() === sessionDate.getTime()
            && candidate.activity.trim().toLocaleLowerCase('en') === String(activity).trim().toLocaleLowerCase('en');
        });
        if (session && req.user && await mayAccessAttendanceSession(req.user.role, req.user.id, session)) {
          res.json({ success: true, reused: true, message: 'Another authorized operator started this fall-in; the active session is now available.', session });
          return;
        }
      } catch {
        // Fall through to the generic failure response. No database error text is returned.
      }
    }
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
          presentCount: attendance.filter((a) => a.status === 'PRESENT' || a.status === 'MANUAL_PRESENT').length,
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
    const simulationOnly = req.body?.simulationOnly === true;
    const correctionReason = typeof req.body?.correctionReason === 'string' ? req.body.correctionReason.trim() : '';

    if (simulationOnly && process.env.NODE_ENV !== 'development') {
      res.status(404).json({ success: false, message: 'Synthetic attendance simulation is unavailable.' });
      return;
    }
    if (simulationOnly && status !== 'PRESENT') {
      res.status(400).json({ success: false, message: 'Synthetic simulation can only exercise a synthetic present mark.' });
      return;
    }

    const validStatuses = ['PRESENT', 'ABSENT', 'EXCUSED'];
    if (!validStatuses.includes(status)) {
      res.status(400).json({ success: false, message: 'Status must be PRESENT, ABSENT, or EXCUSED' });
      return;
    }

    // 1. Session Existence & Closed Session Validation
    const sessionScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(sessionId), ...sessionScope.where },
      select: { id: true, title: true, activity: true, date: true, status: true, expectedCount: true, targetPlatoon: true },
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
      if (isLocalBiometricVolunteerEnabled()) await clearLocalGallery(session.id);
      res.status(400).json({
        success: false,
        code: 'SESSION_CLOSED',
        message: 'This attendance session has ended and is CLOSED. No further attendance can be marked.',
      });
      return;
    }
    if (session.status !== 'ACTIVE') {
      res.status(409).json({
        success: false,
        code: 'SESSION_NOT_ACTIVE',
        message: `Cannot mark attendance while session status is ${session.status}.`,
      });
      return;
    }

    // 2. Cadet Eligibility Check
    const eligibleCadet = await prisma.user.findFirst({
      where: { id: String(cadetId), role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] } },
      select: { id: true, fullName: true, regimentalNumber: true, phone: true, email: true },
    });
    if (!eligibleCadet) {
      res.status(409).json({
        success: false,
        code: 'CADET_NOT_ACTIVE',
        message: 'Attendance can only be changed for an active or approved cadet. Historical attendance is preserved.',
      });
      return;
    }
    if (simulationOnly && (!eligibleCadet.regimentalNumber.startsWith('TEST-') || !eligibleCadet.email.toLowerCase().endsWith('.invalid'))) {
      res.status(400).json({ success: false, code: 'SYNTHETIC_IDENTITY_REQUIRED', message: 'Simulation accepts only synthetic TEST- identities with a reserved .invalid email.' });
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

    // 4. Existing Attendance Lookup & Duplicate PRESENT Prevention
    const existingAttendance = await prisma.trainingAttendance.findUnique({
      where: {
        sessionId_cadetId: {
          sessionId: session.id,
          cadetId: eligibleCadet.id,
        },
      },
    });

    if (status === 'PRESENT' && existingAttendance && (existingAttendance.status === 'PRESENT' || existingAttendance.status === 'MANUAL_PRESENT')) {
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

    // 5. Approved Leave Conflict Validation (Blocks conflicting PRESENT status)
    if (status === 'PRESENT') {
      const { start: sessionDateStart, end: sessionDateEnd } = nccCalendarDayBounds(session.date);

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

    const verifiedBy = `${req.user.fullName} (${req.user.role})`;
    const now = new Date();

    // 6. Atomic Attendance Write & Session Counter Synchronization in $transaction
    const { record, presentCount, committedSession, notificationIds } = await prisma.$transaction(async (tx) => {
      const sessionClaim = await tx.trainingSession.updateMany({
        where: { id: String(sessionId), status: 'ACTIVE' },
        data: { status: 'ACTIVE' },
      });
      if (sessionClaim.count !== 1) throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });

      const transactionScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const committedSession = await tx.trainingSession.findFirst({
        where: { id: String(sessionId), ...transactionScope.where },
        select: { id: true, title: true, activity: true, date: true, status: true, targetPlatoon: true, activeOperatorId: true, operatorLeaseToken: true, operatorLockExpiresAt: true },
      });
      if (!committedSession) throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      if (committedSession.status !== 'ACTIVE') throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });
      if (biometricProof && (committedSession.activeOperatorId !== req.user!.id
        || committedSession.operatorLeaseToken !== biometricProof.leaseToken
        || !committedSession.operatorLockExpiresAt
        || committedSession.operatorLockExpiresAt <= new Date())) {
        throw Object.assign(new Error('STALE_OPERATOR_LEASE'), { code: 'STALE_OPERATOR_LEASE' });
      }
      if (!(await drillInstructorMayAccessTarget(req.user!.role, req.user!.id, committedSession.targetPlatoon, tx))) {
        throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      }

      const committedCadet = await tx.user.findFirst({
        where: {
          id: String(cadetId), role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] },
          ...(committedSession.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(committedSession.targetPlatoon)
            ? { platoonName: committedSession.targetPlatoon }
            : {}),
        },
        select: { id: true, fullName: true, regimentalNumber: true, phone: true, platoonName: true, email: true },
      });
      if (!committedCadet) throw Object.assign(new Error('CADET_NOT_ELIGIBLE'), { code: 'CADET_NOT_ELIGIBLE' });
      if (simulationOnly && (!committedCadet.regimentalNumber.startsWith('TEST-') || !committedCadet.email.toLowerCase().endsWith('.invalid'))) {
        throw Object.assign(new Error('SYNTHETIC_IDENTITY_REQUIRED'), { code: 'SYNTHETIC_IDENTITY_REQUIRED' });
      }
      if (!attendanceCadetInScope(transactionScope.authorizedCadetIds, committedCadet.id)) {
        throw Object.assign(new Error('NOT_ELIGIBLE'), { code: 'NOT_ELIGIBLE' });
      }

      const currentAttendance = await tx.trainingAttendance.findUnique({
        where: { sessionId_cadetId: { sessionId: committedSession.id, cadetId: committedCadet.id } },
        select: { status: true },
      });
      if (status === 'PRESENT' && (currentAttendance?.status === 'PRESENT' || currentAttendance?.status === 'MANUAL_PRESENT')) {
        throw Object.assign(new Error('ALREADY_MARKED'), { code: 'ALREADY_MARKED' });
      }
      if (status === 'PRESENT') {
        const { start: dayStart, end: dayEnd } = nccCalendarDayBounds(committedSession.date);
        const currentLeave = await tx.leave.findFirst({
          where: { cadetId: committedCadet.id, status: 'APPROVED', startDate: { lte: dayEnd }, endDate: { gte: dayStart } },
          select: { id: true },
        });
        if (currentLeave) throw Object.assign(new Error('APPROVED_LEAVE'), { code: 'APPROVED_LEAVE' });
      }
      if (currentAttendance && currentAttendance.status !== status && correctionReason.length < 8) {
        throw Object.assign(new Error('CORRECTION_REASON_REQUIRED'), { code: 'CORRECTION_REASON_REQUIRED' });
      }

      const biometricAttempt = biometricProof ? await tx.biometricVerificationAttempt.create({ data: {
        sessionId: committedSession.id,
        operatorId: req.user!.id,
        matchedCadetId: committedCadet.id,
        outcome: 'VERIFIED_PRESENT',
        livenessOutcome: biometricProof.livenessOutcome,
        confidenceScore: biometricProof.confidenceScore,
        providerId: biometricProof.providerId,
      }, select: { id: true } }) : null;
      const verificationMethod = biometricProof ? 'BIOMETRIC_PROVIDER' : simulationOnly ? 'SIMULATION_TEST' : 'MANUAL_AUDITED';

      const record = await tx.trainingAttendance.upsert({
        where: {
          sessionId_cadetId: {
            sessionId: committedSession.id,
            cadetId: committedCadet.id,
          },
        },
        create: {
          sessionId: committedSession.id,
          cadetId: committedCadet.id,
          status,
          verificationMethod,
          verificationStatus: 'VERIFIED',
          confidenceScore: biometricProof?.confidenceScore,
          verificationAttemptId: biometricAttempt?.id,
          verifiedBy: simulationOnly ? `${verifiedBy} — SYNTHETIC SIMULATION` : verifiedBy,
          createdAt: now,
        },
        update: {
          status,
          verificationMethod,
          verificationStatus: 'VERIFIED',
          confidenceScore: biometricProof?.confidenceScore,
          verificationAttemptId: biometricAttempt?.id,
          verifiedBy: simulationOnly ? `${verifiedBy} — SYNTHETIC SIMULATION` : verifiedBy,
        },
        include: {
          // Return only the non-sensitive identity fields required by the
          // scanner confirmation. Phone remains available from committedCadet
          // for the existing post-commit notification path.
          cadet: { select: { id: true, fullName: true, regimentalNumber: true } },
        },
      });

      const presentCount = await tx.trainingAttendance.count({ where: { sessionId: committedSession.id, status: { in: ['PRESENT', 'MANUAL_PRESENT'] } } });

      const visiblePresentCount = transactionScope.authorizedCadetIds === null
        ? presentCount
        : await tx.trainingAttendance.count({
          where: { sessionId: committedSession.id, status: { in: ['PRESENT', 'MANUAL_PRESENT'] }, cadetId: { in: transactionScope.authorizedCadetIds } },
        });

      const counterUpdate = await tx.trainingSession.updateMany({
        where: { id: committedSession.id, status: 'ACTIVE' },
        data: {
          presentCount,
          ...(committedSession.activeOperatorId === req.user!.id
            ? { operatorLockExpiresAt: new Date(Date.now() + 5 * 60_000) }
            : {}),
        },
      });
      if (counterUpdate.count !== 1) throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });

      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: simulationOnly ? 'ATTENDANCE_SIMULATION_TEST_MARKED' : biometricProof ? 'BIOMETRIC_ATTENDANCE_MARKED_PRESENT' : status === 'PRESENT' ? 'ATTENDANCE_MARKED_PRESENT' : 'ATTENDANCE_STATUS_UPDATED',
          targetType: 'TrainingAttendance',
          targetId: record.id,
          details: JSON.stringify({
            cadetId: committedCadet.id,
            sessionId: committedSession.id,
            previousStatus: currentAttendance?.status ?? null,
            status,
            method: verificationMethod,
            ...(biometricProof ? { providerId: biometricProof.providerId, confidenceScore: biometricProof.confidenceScore, livenessOutcome: biometricProof.livenessOutcome } : {}),
            ...(currentAttendance && currentAttendance.status !== status ? { correctionReason } : {}),
          }),
        },
      });

      let notificationIds: string[] = [];
      if (status === 'PRESENT' && !simulationOnly) {
        const dateFormatted = new Date(committedSession.date).toLocaleDateString('en-US', {
          timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric',
        });
        const notificationResult = await triggerPresentAttendanceNotifications({
          attendanceId: record.id,
          sessionId: committedSession.id,
          cadet: {
            id: committedCadet.id,
            fullName: committedCadet.fullName,
            phone: committedCadet.phone,
            regimentalNumber: committedCadet.regimentalNumber,
          },
          activityName: committedSession.activity || committedSession.title || 'Training Parade',
          dateStr: dateFormatted,
          timeStr: now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
        }, { db: tx, enqueue: false });
        notificationIds = notificationResult.notificationIds;
      }

      return { record, presentCount: visiblePresentCount, committedSession, notificationIds };
    }, { isolationLevel: 'Serializable' });

    // Only newly persisted intents are handed to the existing in-process
    // dispatcher, and only after the attendance/audit transaction commits.
    enqueuePersistedAttendanceNotifications(notificationIds);

    let faceToPresentMs: number | undefined;
    if (biometricProof?.firstFaceSeenAt !== undefined) {
      faceToPresentMs = faceSeenToPresentMs(biometricProof.firstFaceSeenAt);
      if (biometricProof.localDiagnostics?.length) {
        biometricProof.localDiagnostics[0].faceToPresentMs = faceToPresentMs;
        try { await appendLocalFaceMetrics(biometricProof.localDiagnostics); } catch { /* local diagnostic storage cannot affect committed attendance */ }
      }
    }

    res.json({
      success: true,
      message: biometricProof
        ? `Attendance marked as PRESENT for ${record.cadet.fullName}`
        : simulationOnly
        ? `Synthetic simulation recorded for ${record.cadet.fullName}; this is not biometric verification.`
        : `Attendance marked as ${status} for ${record.cadet.fullName}`,
      record: biometricProof ? toBiometricAttendanceConfirmation(record) : record,
      presentCount,
      simulationOnly,
      notifications: status === 'PRESENT' && !simulationOnly ? { sms: 'QUEUED', whatsapp: 'QUEUED' } : undefined,
      ...(faceToPresentMs !== undefined && isLocalScanDiagnosticsEnabled() ? { faceToPresentMs } : {}),
      ...(biometricProof?.localDiagnostics ? { diagnostics: biometricProof.localDiagnostics } : {}),
    });
  } catch (error: any) {
    if (error?.code === 'CORRECTION_REASON_REQUIRED') {
      res.status(400).json({ success: false, code: error.code, message: 'A correction reason of at least 8 characters is required.' });
      return;
    }
    if (error?.code === 'SYNTHETIC_IDENTITY_REQUIRED') {
      res.status(400).json({ success: false, code: error.code, message: 'Simulation accepts only synthetic test identities.' });
      return;
    }
    if (['SESSION_NOT_ACTIVE', 'SESSION_NOT_VISIBLE', 'CADET_NOT_ELIGIBLE', 'NOT_ELIGIBLE', 'APPROVED_LEAVE', 'ALREADY_MARKED', 'STALE_OPERATOR_LEASE'].includes(error?.code)) {
      const messages: Record<string, string> = {
        SESSION_NOT_VISIBLE: 'Attendance session not found or no longer in your authorized scope.',
        SESSION_NOT_ACTIVE: 'This session is paused or closed. Resume it explicitly before marking attendance.',
        CADET_NOT_ELIGIBLE: 'This cadet is no longer active or eligible for the session.',
        NOT_ELIGIBLE: 'This cadet is outside your current assigned attendance scope.',
        APPROVED_LEAVE: 'This cadet has approved leave for the session date and cannot be marked present.',
        ALREADY_MARKED: 'This cadet is already marked present for the session.',
        STALE_OPERATOR_LEASE: 'Scanner lease expired or changed before attendance was recorded. Reopen the scanner to acquire control.',
      };
      const statusCode = error.code === 'SESSION_NOT_VISIBLE' ? 404 : error.code === 'SESSION_NOT_ACTIVE' || error.code === 'ALREADY_MARKED' || error.code === 'STALE_OPERATOR_LEASE' ? 409 : error.code === 'APPROVED_LEAVE' ? 400 : 403;
      res.status(statusCode).json({ success: false, code: error.code, duplicate: error.code === 'ALREADY_MARKED', message: messages[error.code] });
      return;
    }
    if (error?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'SESSION_CONCURRENT_UPDATE', message: 'The session changed during attendance marking. Refresh and try again.' });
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

    const stats = aggregateAttendanceStatuses(records.map((record) => record.status));

    res.json({
      success: true,
      stats,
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
      const stats = aggregateAttendanceStatuses(c.trainingAttendances.map((attendance) => attendance.status));

      return {
        id: c.id,
        fullName: c.fullName,
        regimentalNumber: c.regimentalNumber,
        platoonName: c.platoonName,
        year: c.year,
        branch: c.branch,
        stats,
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
    if (!['PLATOON_SENIOR', 'SENIOR', 'ADMIN_ANO'].includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Unauthorized attendance import.' });
      return;
    }

    const { sessionId, records } = req.body;

    if (!sessionId || !Array.isArray(records) || records.length === 0 || records.length > 500) {
      res.status(400).json({ success: false, message: 'Session ID and valid records list are required' });
      return;
    }

    const session = await prisma.trainingSession.findUnique({
      where: { id: String(sessionId) },
      select: { id: true, status: true, date: true, targetPlatoon: true, conductedBy: true },
    });
    if (!session) {
      res.status(404).json({ success: false, message: 'Parade training session not found' });
      return;
    }
    if (!(await mayAccessAttendanceSession(req.user.role, req.user.id, session))) {
      res.status(404).json({ success: false, message: 'Parade training session not found' });
      return;
    }
    if (session.status !== 'ACTIVE') {
      res.status(409).json({ success: false, message: 'Attendance session is not active.' });
      return;
    }

    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    const seenCadetIds = new Set<string>();

    const errors: string[] = [];
    const acceptedRecords: Array<{
      cadetId: string;
      fullName: string;
      regimentalNumber: string;
      status: 'PRESENT' | 'ABSENT' | 'EXCUSED';
      correctionReason: string | null;
    }> = [];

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
        select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, phone: true, platoonName: true },
      });

      if (!cadet) {
        errors.push('A cadet record was not found or is not active.');
        continue;
      }

      if (!attendanceCadetInScope(authorizedIds, cadet.id)) {
        errors.push('A cadet is outside your authorized attendance scope.');
        continue;
      }
      if (session.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(session.targetPlatoon)
        && cadet.platoonName !== session.targetPlatoon) {
        errors.push('A cadet is outside this session’s platoon roster.');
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
      const status = rawStatus as 'PRESENT' | 'ABSENT' | 'EXCUSED';

      const existingRecord = await prisma.trainingAttendance.findUnique({
        where: { sessionId_cadetId: { sessionId: session.id, cadetId: cadet.id } },
        select: { status: true },
      });
      const correctionReason = typeof item.correctionReason === 'string' ? item.correctionReason.trim() : '';
      if (existingRecord && existingRecord.status !== status && correctionReason.length < 8) {
        errors.push('An existing attendance change requires a correction reason of at least 8 characters.');
        continue;
      }

      if (status === 'PRESENT') {
        const { start: dayStart, end: dayEnd } = nccCalendarDayBounds(session.date);
        const leave = await prisma.leave.findFirst({ where: { cadetId: cadet.id, status: 'APPROVED', startDate: { lte: dayEnd }, endDate: { gte: dayStart } }, select: { id: true } });
        if (leave) {
          errors.push('A cadet on approved leave cannot be marked present.');
          continue;
        }
      }
      acceptedRecords.push({
        cadetId: cadet.id,
        fullName: cadet.fullName,
        regimentalNumber: cadet.regimentalNumber,
        status,
        correctionReason: correctionReason || null,
      });
    }

    const successCount = acceptedRecords.length === 0 ? 0 : await prisma.$transaction(async (tx) => {
      const activeSessionClaim = await tx.trainingSession.updateMany({
        where: { id: session.id, status: 'ACTIVE' },
        data: { status: 'ACTIVE' },
      });
      if (activeSessionClaim.count !== 1) throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });
      const currentSession = await tx.trainingSession.findUnique({
        where: { id: session.id },
        select: { id: true, status: true, conductedBy: true, targetPlatoon: true, date: true },
      });
      if (!currentSession || currentSession.status !== 'ACTIVE') {
        throw new Error('Attendance session is no longer active.');
      }
      if (!(await mayAccessAttendanceSession(req.user!.role, req.user!.id, currentSession, tx))) {
        throw Object.assign(new Error('SESSION_NOT_VISIBLE'), { code: 'SESSION_NOT_VISIBLE' });
      }
      const transactionAuthorizedIds = await getAuthorizedCadetIds(req.user!.role, req.user!.id, tx);

      for (const item of acceptedRecords) {
        const cadetStillEligible = await tx.user.findFirst({
          where: {
            id: item.cadetId,
            role: 'CADET',
            status: { in: ['APPROVED', 'ACTIVE'] },
            ...(currentSession.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(currentSession.targetPlatoon)
              ? { platoonName: currentSession.targetPlatoon }
              : {}),
          },
          select: { id: true },
        });
        if (!cadetStillEligible) {
          throw Object.assign(new Error('Attendance import eligibility changed.'), { code: 'ATTENDANCE_ELIGIBILITY_CHANGED' });
        }
        if (!attendanceCadetInScope(transactionAuthorizedIds, item.cadetId)) {
          throw Object.assign(new Error('Attendance import authorization changed.'), { code: 'ATTENDANCE_SCOPE_CHANGED' });
        }

        if (item.status === 'PRESENT') {
          const { start: dayStart, end: dayEnd } = nccCalendarDayBounds(currentSession.date);
          const approvedLeave = await tx.leave.findFirst({
            where: {
              cadetId: item.cadetId,
              status: 'APPROVED',
              startDate: { lte: dayEnd },
              endDate: { gte: dayStart },
            },
            select: { id: true },
          });
          if (approvedLeave) {
            throw Object.assign(new Error('Attendance import leave eligibility changed.'), { code: 'ATTENDANCE_LEAVE_CONFLICT' });
          }
        }

        const existingRecord = await tx.trainingAttendance.findUnique({
          where: { sessionId_cadetId: { sessionId: session.id, cadetId: item.cadetId } },
          select: { status: true },
        });
        if (existingRecord && existingRecord.status !== item.status && (!item.correctionReason || item.correctionReason.length < 8)) {
          throw Object.assign(new Error('Attendance correction reason required.'), { code: 'ATTENDANCE_CORRECTION_REASON_REQUIRED' });
        }

        const verifiedBy = `${req.user!.fullName || 'Officer'} (${req.user!.role}) — SHEET_IMPORT`;
        const record = await tx.trainingAttendance.upsert({
          where: { sessionId_cadetId: { sessionId: session.id, cadetId: item.cadetId } },
          create: {
            sessionId: session.id,
            cadetId: item.cadetId,
            status: item.status,
            verificationMethod: 'MANUAL_AUDITED',
            verificationStatus: 'VERIFIED',
            verifiedBy,
          },
          update: {
            status: item.status,
            verificationMethod: 'MANUAL_AUDITED',
            verificationStatus: 'VERIFIED',
            verifiedBy,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: req.user!.id,
            actorName: req.user!.fullName,
            action: item.status === 'PRESENT' ? 'ATTENDANCE_MARKED_PRESENT' : 'ATTENDANCE_STATUS_UPDATED',
            targetType: 'TrainingAttendance',
            targetId: record.id,
            details: JSON.stringify({
              cadetId: item.cadetId,
              sessionId: session.id,
              previousStatus: existingRecord?.status ?? null,
              status: item.status,
              method: 'SHEET_IMPORT',
              ...(existingRecord && existingRecord.status !== item.status ? { correctionReason: item.correctionReason } : {}),
            }),
          },
        });
      }

      const presentCount = await tx.trainingAttendance.count({ where: { sessionId: session.id, status: { in: ['PRESENT', 'MANUAL_PRESENT'] } } });
      const counterUpdate = await tx.trainingSession.updateMany({
        where: { id: session.id, status: 'ACTIVE' },
        data: { presentCount },
      });
      if (counterUpdate.count !== 1) throw Object.assign(new Error('SESSION_NOT_ACTIVE'), { code: 'SESSION_NOT_ACTIVE' });
      return acceptedRecords.length;
    }, { isolationLevel: 'Serializable' });

    res.json({
      success: true,
      message: `Successfully processed ${successCount} attendance records from Google Sheet / CSV.`,
      successCount,
      errorsCount: errors.length,
      errors: errors.slice(0, 10),
    });
  } catch (error: any) {
    if (error?.code === 'SESSION_NOT_ACTIVE' || error?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: 'Attendance session changed while importing. Refresh and retry.' });
      return;
    }
    if (error?.code === 'SESSION_NOT_VISIBLE') {
      res.status(404).json({ success: false, message: 'Parade training session not found' });
      return;
    }
    if (['ATTENDANCE_ELIGIBILITY_CHANGED', 'ATTENDANCE_SCOPE_CHANGED', 'ATTENDANCE_LEAVE_CONFLICT'].includes(error?.code)) {
      res.status(409).json({ success: false, code: 'ATTENDANCE_ELIGIBILITY_CHANGED', message: 'Cadet eligibility changed while importing. Refresh the roster and retry.' });
      return;
    }
    if (error?.code === 'ATTENDANCE_CORRECTION_REASON_REQUIRED') {
      res.status(400).json({ success: false, code: error.code, message: 'Each attendance correction requires a reason of at least 8 characters.' });
      return;
    }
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

    const session = await prisma.trainingSession.findUnique({
      where: { id: String(sessionId) },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    if (!(await mayAccessAttendanceSession(req.user!.role, req.user!.id, session))) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    if (session.status === 'CLOSED') {
      const closedScope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
      const closedRows = await prisma.trainingAttendance.findMany({
        where: {
          sessionId: session.id,
          ...(closedScope.authorizedCadetIds === null ? {} : { cadetId: { in: closedScope.authorizedCadetIds } }),
          ...(session.targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(session.targetPlatoon)
            ? { cadet: { is: { platoonName: session.targetPlatoon } } }
            : {}),
        },
        select: { cadetId: true, status: true },
      });
      const closedPresent = closedRows.filter((row) => row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT').length;
      const closedAbsent = closedRows.filter((row) => row.status === 'ABSENT').length;
      const closedExcused = closedRows.filter((row) => row.status === 'EXCUSED').length;
      const closedExpected = closedPresent + closedAbsent;
      res.status(200).json({
        success: true,
        idempotent: true,
        message: 'Attendance Session Closed',
        session: { ...session, expectedCount: closedExpected, presentCount: closedPresent, absentCount: closedAbsent },
        summary: {
          expected: closedExpected,
          totalRoster: closedRows.length,
          present: closedPresent,
          absent: closedAbsent,
          totalAbsent: closedAbsent,
          excused: closedExcused,
          unexcusedCount: closedAbsent,
          excusedCount: closedExcused,
          absentNotifications: { smsQueued: 0, whatsappQueued: 0 },
        },
        absentCadets: [],
      });
      return;
    }

    if (!['ACTIVE', 'PAUSED'].includes(session.status)) {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: 'Only an active attendance session can be closed.' });
      return;
    }

    const endTime = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    // Reconcile the session's full currently scoped roster; leave changes status, not membership.
    const absentCadetsList: any[] = [];
    const notificationIds: string[] = [];
    const sessionDate = nccCalendarDayBounds(session.date);
    const sessionDateFormatted = new Date(session.date).toLocaleDateString('en-US', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    const finalized = await prisma.$transaction(async (tx) => {
      // Claim closure on the same row used by manual marking. The transient
      // CLOSING value is invisible until commit; competing marks wait and then
      // fail their ACTIVE predicate, or serialize before this close.
      const closeClaim = await tx.trainingSession.updateMany({
        where: { id: session.id, status: { in: ['ACTIVE', 'PAUSED'] } },
        data: { status: 'CLOSING' },
      });
      if (closeClaim.count !== 1) {
        throw Object.assign(new Error('Attendance session is no longer active.'), { code: 'SESSION_NOT_ACTIVE' });
      }

      const lockedSession = await tx.trainingSession.findUnique({
        where: { id: session.id },
        select: { id: true, title: true, activity: true, date: true, status: true, targetPlatoon: true },
      });
      if (!lockedSession || lockedSession.status !== 'CLOSING') {
        throw Object.assign(new Error('Attendance session is no longer active.'), { code: 'SESSION_NOT_ACTIVE' });
      }
      if (!(await mayAccessAttendanceSession(req.user!.role, req.user!.id, lockedSession, tx))) {
        throw Object.assign(new Error('Attendance session is not visible.'), { code: 'SESSION_NOT_VISIBLE' });
      }

      // Closure reconciles the complete in-scope roster. Approved leave affects
      // the final status, not whether the cadet appears in the report.
      // A Unit Contingent fall-in may be operated by more than one currently
      // authorized Senior/Platoon Senior. Reconcile the entire unit roster so
      // marks made by a second operator are not lost at closure. Response rows
      // and counts below remain filtered to the caller's current assignment.
      const transactionRoster = await getSessionReportingRoster(
        'ADMIN_ANO',
        req.user!.id,
        lockedSession.targetPlatoon || 'Unit Contingent',
        lockedSession.date,
        tx,
      );
      const responseScope = await getAttendanceSessionAccessScope(req.user!.role, req.user!.id, tx);
      const responseCadetIds = responseScope.authorizedCadetIds === null
        ? new Set(transactionRoster.map((cadet) => cadet.id))
        : new Set(responseScope.authorizedCadetIds);
      const responseRoster = transactionRoster.filter((cadet) => responseCadetIds.has(cadet.id));
      const transactionRosterIds = transactionRoster.map((cadet) => cadet.id);
      const latestAttendanceRows = transactionRosterIds.length === 0 ? [] : await tx.trainingAttendance.findMany({
        where: { sessionId: lockedSession.id, cadetId: { in: transactionRosterIds }, status: { in: ['PRESENT', 'MANUAL_PRESENT'] } },
        select: { cadetId: true },
      });
      const latestPresentIds = new Set(latestAttendanceRows.map((record: { cadetId: string }) => record.cadetId));
      const transactionAbsentCandidates: Array<{ cadet: typeof transactionRoster[number]; leave: any; status: 'ABSENT' | 'EXCUSED'; method: 'NO_ATTENDANCE' | 'APPROVED_LEAVE'; reason: string }> = [];
      let unexcusedCount = 0;
      let excusedCount = 0;
      absentCadetsList.length = 0;

      for (const cadet of transactionRoster) {
        if (latestPresentIds.has(cadet.id)) continue;
        const leave = await tx.leave.findFirst({
          where: { cadetId: cadet.id, status: 'APPROVED', startDate: { lte: sessionDate.end }, endDate: { gte: sessionDate.start } },
        });
        const status = leave ? 'EXCUSED' : 'ABSENT';
        const method = leave ? 'APPROVED_LEAVE' : 'NO_ATTENDANCE';
        const reason = leave ? `Approved Leave: ${leave.reason}` : 'Unexcused Absence';
        if (leave) excusedCount++; else unexcusedCount++;
        transactionAbsentCandidates.push({ cadet, leave, status, method, reason });
        absentCadetsList.push({
          id: cadet.id,
          fullName: cadet.fullName,
          regimentalNumber: cadet.regimentalNumber,
          platoonName: cadet.platoonName,
          statusCategory: leave ? 'Excused — Approved Leave' : 'Absent — No Attendance',
          reason,
          hasLeave: Boolean(leave),
          smsStatus: leave ? 'EXEMPT (APPROVED LEAVE)' : (cadet.phone ? 'QUEUED' : 'FAILED (NO PHONE)'),
          whatsappStatus: leave ? 'EXEMPT (APPROVED LEAVE)' : (cadet.phone ? 'QUEUED' : 'FAILED (NO PHONE)'),
          maskedPhone: maskPhoneNumber(cadet.phone || ''),
        });
      }

      for (const candidate of transactionAbsentCandidates) {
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
          const notificationResult = await triggerAbsentAttendanceNotifications({
            attendanceId: absentRecord.id,
            sessionId: lockedSession.id,
            cadet: {
              id: candidate.cadet.id,
              fullName: candidate.cadet.fullName,
              phone: candidate.cadet.phone,
              regimentalNumber: candidate.cadet.regimentalNumber,
            },
            activityName: lockedSession.activity || lockedSession.title || 'Training Parade',
            dateStr: sessionDateFormatted,
            timeStr: endTime,
          }, { db: tx, enqueue: false });
          notificationIds.push(...(notificationResult.notificationIds || []));
        }
      }
      const updated = await tx.trainingSession.update({
        where: { id: session.id },
        data: {
          status: 'CLOSED',
          endTime,
          pausedAt: null,
          activeOperatorId: null,
          operatorLockedAt: null,
          operatorLockExpiresAt: null,
          expectedCount: latestPresentIds.size + unexcusedCount,
          presentCount: latestPresentIds.size,
          absentCount: unexcusedCount,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_SESSION_FINALIZED',
          targetType: 'TrainingSession',
          targetId: session.id,
          details: `Finalized session ${session.id} (${lockedSession.title}). Roster=${transactionRoster.length}, Expected=${latestPresentIds.size + unexcusedCount}, Present=${latestPresentIds.size}, Absent=${unexcusedCount}, Excused=${excusedCount}. Queued ${unexcusedCount} Absent SMS and ${unexcusedCount} Absent WhatsApp notifications.`,
        },
      });
      const responsePresentCount = responseRoster.filter((cadet) => latestPresentIds.has(cadet.id)).length;
      const responseAbsentCandidates = transactionAbsentCandidates.filter((candidate) => responseCadetIds.has(candidate.cadet.id));
      const responseExcusedCount = responseAbsentCandidates.filter((candidate) => candidate.status === 'EXCUSED').length;
      const responseUnexcusedCount = responseAbsentCandidates.filter((candidate) => candidate.status === 'ABSENT').length;
      return {
        session: updated,
        expectedCount: responsePresentCount + responseUnexcusedCount,
        totalRosterCount: responseRoster.length,
        presentCount: responsePresentCount,
        absentCount: responseUnexcusedCount,
        unexcusedCount: responseUnexcusedCount,
        excusedCount: responseExcusedCount,
        notificationEligibleCount: unexcusedCount,
        notificationIds: [...notificationIds],
        absentCadets: absentCadetsList.filter((cadet) => responseCadetIds.has(cadet.id)),
      };
    }, { isolationLevel: 'Serializable' });

    enqueuePersistedAttendanceNotifications(finalized.notificationIds);
    if (isLocalBiometricVolunteerEnabled()) await clearLocalGallery(session.id);

    res.json({
      success: true,
      message: 'Attendance Session Closed',
      session: {
        ...finalized.session,
        expectedCount: finalized.expectedCount,
        presentCount: finalized.presentCount,
        absentCount: finalized.unexcusedCount,
      },
      summary: {
        expected: finalized.expectedCount,
        totalRoster: finalized.totalRosterCount,
        present: finalized.presentCount,
        absent: finalized.unexcusedCount,
        totalAbsent: finalized.unexcusedCount,
        excused: finalized.excusedCount,
        unexcusedCount: finalized.unexcusedCount,
        excusedCount: finalized.excusedCount,
        absentNotifications: {
          smsQueued: finalized.notificationEligibleCount,
          whatsappQueued: finalized.notificationEligibleCount,
        },
      },
      absentCadets: finalized.absentCadets,
    });
  } catch (error) {
    if ((error as any)?.code === 'SESSION_NOT_ACTIVE') {
      res.status(409).json({ success: false, code: 'SESSION_NOT_ACTIVE', message: 'Only an active attendance session can be closed.' });
      return;
    }
    if ((error as any)?.code === 'P2034') {
      res.status(409).json({ success: false, code: 'SESSION_CONCURRENT_UPDATE', message: 'The session changed during closure. Refresh and try again.' });
      return;
    }
    console.error('endAttendanceSession error:', error);
    res.status(500).json({ success: false, message: 'Failed to end attendance session' });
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
    }, { isolationLevel: 'Serializable' });
    res.json({ success: true, session: result, message: desiredStatus === 'PAUSED' ? 'Attendance session paused.' : 'Attendance session resumed.' });
  } catch (error: any) {
    if (error?.code === 'SESSION_NOT_VISIBLE') { res.status(404).json({ success: false, message: 'Attendance session not found.' }); return; }
    if (error?.code === 'SESSION_STATE_CHANGED' || error?.code === 'P2034') { res.status(409).json({ success: false, code: 'SESSION_STATE_CHANGED', message: 'The session state changed. Refresh and try again.' }); return; }
    console.error('setAttendanceSessionPaused error:', error);
    res.status(500).json({ success: false, message: 'Attendance session could not be updated.' });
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
        statusLabel: a.status === 'EXCUSED'
          ? a.verificationMethod === 'APPROVED_LEAVE' ? 'Excused — Approved Leave' : 'Excused'
          : 'Absent — No Attendance',
        verificationMethod: a.verificationMethod,
      })),
    });
  } catch (error) {
    console.error('getSessionAbsentList error:', error);
    res.status(500).json({ success: false, message: 'Failed to get absent list' });
  }
};

// 11. Biometric Enrollment: Store 128-d Face Embedding in DB
export const enrollBiometricTemplate = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
  if (!['ADMIN_ANO', 'PLATOON_SENIOR', 'SENIOR'].includes(req.user.role)) {
    res.status(403).json({ success: false, message: 'Unauthorized: Insufficient enrollment privileges.' });
    return;
  }
  rejectUnclearedBiometricOperation(res);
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
      const revokedConsents = await tx.biometricConsent.updateMany({
        where: { subjectCadetId: cadetId, revokedAt: null },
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
    });
    res.json({ success: true, deleted: result.count === 1, message: 'Biometric consent revocation recorded.' });
  } catch (error) {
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
  if (!isLocalBiometricVolunteerEnabled()) { rejectUnclearedBiometricOperation(res); return; }
  try {
    const authorizedIds = await getAuthorizedCadetIds(req.user.role, req.user.id);
    const cadets = await prisma.user.findMany({
      where: { role: 'CADET', status: { in: ['APPROVED', 'ACTIVE'] }, ...(authorizedIds === null ? {} : { id: { in: authorizedIds } }) },
      select: {
        id: true, fullName: true, regimentalNumber: true, platoonName: true,
        biometricEnrollment: { select: { status: true, enrolledAt: true, revokedAt: true, enrolledBy: { select: { fullName: true } } } },
        biometricConsents: { where: { purpose: 'ATTENDANCE_1_TO_1' }, orderBy: { consentedAt: 'desc' }, take: 1, select: { id: true, consentedAt: true, revokedAt: true, policyVersion: true } },
      },
      orderBy: { fullName: 'asc' },
    });
    res.json({ success: true, localVolunteerOnly: true, cadets: cadets.map((cadet) => ({
      id: cadet.id, fullName: cadet.fullName, regimentalNumber: cadet.regimentalNumber, platoonName: cadet.platoonName,
      enrollmentStatus: cadet.biometricEnrollment?.status || 'NOT_ENROLLED',
      enrolledAt: cadet.biometricEnrollment?.enrolledAt || null,
      enrolledBy: cadet.biometricEnrollment?.enrolledBy?.fullName || null,
      hasActiveConsent: Boolean(cadet.biometricConsents[0] && !cadet.biometricConsents[0].revokedAt),
    })) });
  } catch (error) {
    console.error('getBiometricEnrollmentRoster error:', error);
    res.status(500).json({ success: false, message: 'Unable to load the scoped face enrollment roster.' });
  }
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

    const { start: dayStart, end: dayEnd } = nccCalendarDayBounds(session.date);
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
    const ledger = await getSessionNotificationAuditLedger(
      session.id,
      sessionScope.authorizedCadetIds,
      session.targetPlatoon,
    );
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
      select: { id: true, expectedCount: true, presentCount: true, status: true, targetPlatoon: true, date: true },
    });

    if (!session) {
      res.status(404).json({ success: false, message: 'Session not found' });
      return;
    }

    const targetPlatoon = session.targetPlatoon || 'Unit Contingent';
    const closed = session.status === 'CLOSED';
    const reportingRoster = closed
      ? await prisma.trainingAttendance.findMany({
        where: {
          sessionId: session.id,
          ...(sessionScope.authorizedCadetIds === null ? {} : { cadetId: { in: sessionScope.authorizedCadetIds } }),
          ...(targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)
            ? { cadet: { is: { platoonName: targetPlatoon } } }
            : {}),
        },
        select: { cadetId: true, status: true },
      })
      : await getSessionReportingRoster(req.user.role, req.user.id, targetPlatoon, session.date);
    const rosterIds = reportingRoster.map((row: any) => closed ? row.cadetId : row.id);
    const attendanceRows = closed
      ? reportingRoster
      : rosterIds.length
        ? await prisma.trainingAttendance.findMany({
          where: { sessionId: session.id, cadetId: { in: rosterIds } },
          select: { cadetId: true, status: true },
        })
        : [];
    const presentIds = new Set(attendanceRows.filter((row: any) => row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT').map((row: any) => row.cadetId));
    const leaveIds = closed ? new Set<string>() : await getApprovedLeaveCadetIds(prisma, rosterIds, session.date);
    const excusedCount = closed
      ? attendanceRows.filter((row: any) => row.status === 'EXCUSED').length
      : [...leaveIds].filter((cadetId) => !presentIds.has(cadetId)).length;
    const livePresent = presentIds.size;
    const liveExpected = Math.max(0, rosterIds.length - excusedCount);
    const liveRemaining = Math.max(0, liveExpected - livePresent);

    res.json({
      success: true,
      sessionId: session.id,
      sessionStatus: session.status,
      stats: {
        expected: liveExpected,
        present: livePresent,
        excused: excusedCount,
        remaining: liveRemaining,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('getSessionLiveStats error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve live session stats' });
  }
};

/** Authorized, non-biometric attendance report for a single session. */
export const getAttendanceSessionReport = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) { res.status(401).json({ success: false, message: 'Authentication required' }); return; }
    const scope = await getAttendanceSessionAccessScope(req.user.role, req.user.id);
    const session = await prisma.trainingSession.findFirst({
      where: { id: String(req.params.sessionId), ...scope.where },
      select: { id: true, title: true, activity: true, date: true, status: true, expectedCount: true, targetPlatoon: true },
    });
    if (!session) { res.status(404).json({ success: false, message: 'Attendance session not found.' }); return; }

    const targetPlatoon = session.targetPlatoon || 'Unit Contingent';
    const closed = session.status === 'CLOSED';
    const scopedAttendanceWhere = {
      sessionId: session.id,
      ...(scope.authorizedCadetIds === null ? {} : { cadetId: { in: scope.authorizedCadetIds } }),
      ...(targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)
        ? { cadet: { is: { platoonName: targetPlatoon } } }
        : {}),
    };
    const eligibleRoster: AttendanceCadet[] = closed
      ? (await prisma.trainingAttendance.findMany({
        where: scopedAttendanceWhere,
        select: {
          status: true,
          createdAt: true,
          verificationMethod: true,
          cadet: { select: { id: true, fullName: true, regimentalNumber: true, collegeRollNumber: true, platoonName: true, phone: true, cadetCategory: true } },
        },
        orderBy: { cadet: { fullName: 'asc' } },
      })).map((record: any) => record.cadet)
      : await getSessionReportingRoster(req.user.role, req.user.id, targetPlatoon, session.date);
    const eligibleIds = eligibleRoster.map((cadet) => cadet.id);
    const attendance = closed
      ? await prisma.trainingAttendance.findMany({
        where: scopedAttendanceWhere,
        select: {
          status: true,
          createdAt: true,
          verificationMethod: true,
          cadet: { select: { id: true, fullName: true, regimentalNumber: true, platoonName: true, cadetCategory: true } },
        },
        orderBy: { cadet: { fullName: 'asc' } },
      })
      : eligibleIds.length ? await prisma.trainingAttendance.findMany({
        where: { sessionId: session.id, cadetId: { in: eligibleIds } },
        select: {
          status: true,
          createdAt: true,
          verificationMethod: true,
          cadet: { select: { id: true, fullName: true, regimentalNumber: true, platoonName: true } },
        },
        orderBy: { cadet: { fullName: 'asc' } },
      }) : [];
    const approvedLeaveIds = closed ? new Set<string>() : await getApprovedLeaveCadetIds(prisma, eligibleIds, session.date);
    const attendanceByCadet = new Map(attendance.map((record) => [record.cadet.id, record]));
    const reportRecords = eligibleRoster.map((cadet) => {
      const record = attendanceByCadet.get(cadet.id);
      const status = record?.status === 'PRESENT' || record?.status === 'MANUAL_PRESENT'
        ? record.status
        : approvedLeaveIds.has(cadet.id)
          ? 'EXCUSED'
          : record?.status || 'PENDING';
      return { cadet, record, status };
    });
    const excusedCount = reportRecords.filter((row) => row.status === 'EXCUSED').length;
    const eligibleCount = Math.max(0, reportRecords.length - excusedCount);
    const counts = {
      totalRoster: reportRecords.length,
      eligible: eligibleCount,
      expected: eligibleCount,
      present: reportRecords.filter((row) => row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT').length,
      absent: reportRecords.filter((row) => row.status === 'ABSENT').length,
      excused: excusedCount,
      pending: reportRecords.filter((row) => row.status === 'PENDING' || row.status === 'PENDING_REVIEW').length,
    };
    const seniorWingPresent = reportRecords.filter((row) => row.cadet.cadetCategory === 'SW' && (row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT')).length;
    const seniorDivisionPresent = reportRecords.filter((row) => row.cadet.cadetCategory === 'SD' && (row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT')).length;
    const seniorWingAbsent = reportRecords.filter((row) => row.cadet.cadetCategory === 'SW' && row.status === 'ABSENT').length;
    const seniorDivisionAbsent = reportRecords.filter((row) => row.cadet.cadetCategory === 'SD' && row.status === 'ABSENT').length;
    const unclassifiedCount = reportRecords.filter((row) => row.cadet.cadetCategory !== 'SW' && row.cadet.cadetCategory !== 'SD').length;
    const unclassifiedPresent = reportRecords.filter((row) =>
      row.cadet.cadetCategory !== 'SW' && row.cadet.cadetCategory !== 'SD'
      && (row.status === 'PRESENT' || row.status === 'MANUAL_PRESENT'),
    ).length;
    const platoons = new Map<string, { eligible: number; present: number; absent: number; excused: number }>();
    for (const { cadet, status } of reportRecords) {
      const name = cadet.platoonName || 'Unassigned';
      const current = platoons.get(name) || { eligible: 0, present: 0, absent: 0, excused: 0 };
      if (status !== 'EXCUSED') current.eligible += 1;
      if (status === 'PRESENT' || status === 'MANUAL_PRESENT') current.present += 1;
      if (status === 'ABSENT') current.absent += 1;
      if (status === 'EXCUSED') current.excused += 1;
      platoons.set(name, current);
    }
    res.json({
      success: true,
      report: {
        session: { id: session.id, title: session.title, activity: session.activity, date: session.date, status: session.status },
        counts: { ...counts, percentage: counts.eligible ? Math.round((counts.present / counts.eligible) * 10000) / 100 : 0 },
        platoons: [...platoons.entries()].map(([platoonName, value]) => ({ platoonName, ...value })),
        records: reportRecords.map(({ cadet, record, status }) => {
          return {
            cadetId: cadet.id,
            fullName: cadet.fullName,
            regimentalNumber: cadet.regimentalNumber,
            platoonName: cadet.platoonName,
            cadetCategory: cadet.cadetCategory === 'SW' || cadet.cadetCategory === 'SD' ? cadet.cadetCategory : null,
            cadetCategoryLabel: cadet.cadetCategory === 'SW' ? 'Senior Wing' : cadet.cadetCategory === 'SD' ? 'Senior Division' : 'Unclassified',
            status,
            markedAt: record?.createdAt || null,
            method: record?.verificationMethod || (status === 'EXCUSED' ? 'APPROVED_LEAVE' : null),
          };
        }),
        swSd: {
          complete: unclassifiedCount === 0,
          unclassified: unclassifiedCount,
          unclassifiedPresent,
          totalPresent: counts.present,
          seniorWing: { present: seniorWingPresent, absent: seniorWingAbsent },
          seniorDivision: { present: seniorDivisionPresent, absent: seniorDivisionAbsent },
          // Keep the total inclusive of unclassified PRESENT records.
          totalAbsent: seniorWingAbsent + seniorDivisionAbsent,
        },
        categoryBreakdownAvailable: unclassifiedCount === 0,
        categoryBreakdownNote: unclassifiedCount ? `${unclassifiedCount} cadet(s) lack an administrator-verified SW/SD classification.` : null,
      },
    });
  } catch (error) {
    console.error('getAttendanceSessionReport error:', error);
    res.status(500).json({ success: false, message: 'Attendance report could not be generated.' });
  }
};
