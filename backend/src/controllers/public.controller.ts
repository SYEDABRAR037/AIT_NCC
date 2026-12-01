import { Request, Response } from 'express';
import { prisma } from '../db';

/** Public registration needs only configured platoon names, never staff or cadet records. */
export const getPublicPlatoons = async (_req: Request, res: Response): Promise<void> => {
  try {
    const platoons = await prisma.platoon.findMany({
      orderBy: { name: 'asc' },
      select: { name: true },
    });
    const names = platoons.map(({ name }) => name).sort((left, right) => left.localeCompare(right));
    res.json({ success: true, platoons: names });
  } catch {
    // Do not return database/provider details from a public endpoint.
    console.error('[PUBLIC_PLATOONS] Unable to load configured platoons.');
    res.status(500).json({ success: false, message: 'Unable to load current platoon options.' });
  }
};

export const getPublicStats = async (_req: Request, res: Response): Promise<void> => {
  try {
    // Strictly real database queries - no fake production hardcoded strength
    const approvedCadets = await prisma.user.count({
      where: {
        role: 'CADET',
        status: { in: ['APPROVED', 'ACTIVE'] },
      },
    });

    const platoons = await prisma.platoon.count();
    const upcomingEvents = await prisma.event.count({
      where: {
        isPublic: true,
        eventDate: { gte: new Date() },
      },
    });
    const totalCamps = await prisma.camp.count();
    const totalActivities = await prisma.achievement.count({
      where: { isPublic: true },
    });

    // Query distinct battalions and companies associated with active unit personnel
    const battalions = await prisma.user.findMany({
      where: { status: { in: ['APPROVED', 'ACTIVE'] } },
      select: { battalion: true },
      distinct: ['battalion'],
    });
    const companies = await prisma.user.findMany({
      where: { status: { in: ['APPROVED', 'ACTIVE'] } },
      select: { company: true },
      distinct: ['company'],
    });

    const battalionsCount = battalions.filter((b) => Boolean(b.battalion)).length;
    const companiesCount = companies.filter((c) => Boolean(c.company)).length;

    res.json({
      success: true,
      stats: {
        totalApprovedCadets: approvedCadets,
        platoonsCount: platoons,
        battalionsCount,
        companiesCount,
        upcomingEventsCount: upcomingEvents,
        campsCount: totalCamps,
        activitiesCount: totalActivities,
      },
    });
  } catch (error) {
    console.error('Error fetching public stats:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve unit statistics' });
  }
};

export const getPublicNotices = async (_req: Request, res: Response): Promise<void> => {
  try {
    const notices = await prisma.notice.findMany({
      where: { isPublic: true },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.json({ success: true, notices });
  } catch (error) {
    console.error('Error fetching notices:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve public notices' });
  }
};

export const getPublicEvents = async (_req: Request, res: Response): Promise<void> => {
  try {
    const events = await prisma.event.findMany({
      where: { isPublic: true },
      orderBy: { eventDate: 'asc' },
      take: 10,
    });
    res.json({ success: true, events });
  } catch (error) {
    console.error('Error fetching events:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve events' });
  }
};

export const getPublicAchievements = async (_req: Request, res: Response): Promise<void> => {
  try {
    const achievements = await prisma.achievement.findMany({
      where: { isPublic: true },
      orderBy: { dateAwarded: 'desc' },
      take: 10,
    });
    res.json({ success: true, achievements });
  } catch (error) {
    console.error('Error fetching achievements:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve achievements' });
  }
};

export const getPublicCamps = async (_req: Request, res: Response): Promise<void> => {
  try {
    const camps = await prisma.camp.findMany({
      orderBy: { startDate: 'asc' },
      take: 8,
      select: {
        id: true,
        name: true,
        campType: true,
        location: true,
        startDate: true,
        endDate: true,
        description: true,
        capacity: true,
      },
    });
    res.json({ success: true, camps });
  } catch (error) {
    console.error('Error fetching public camps:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve camps' });
  }
};
