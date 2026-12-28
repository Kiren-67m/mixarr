import { Router } from 'express';
import prisma from '../lib/db.js';
import { requireAuth } from '../middleware/auth.js';
import { createLogger } from '../lib/logger.js';

const logger = createLogger('DashboardRoute');

export const dashboardRouter = Router();

dashboardRouter.use(requireAuth);

// Read the action recorded by the worker, even if a later review changed status.
// Keep names out of the application-wide log and scope both views to the owner.
function subscriptionActivity(userId: number, take: number, action?: 'lidarr' | 'review', before?: number) {
  return prisma.subscriptionResult.findMany({
    where: {
      subscription: { userId },
      workerAction: action ?? { in: ['lidarr', 'review'] },
      ...(before !== undefined && { id: { lt: before } }),
    },
    select: {
      id: true, subscriptionId: true, runId: true, itemType: true, name: true,
      artistName: true, workerAction: true, createdAt: true,
      subscription: { select: { name: true } },
    },
    orderBy: { id: 'desc' },
    take,
  });
}

dashboardRouter.get('/subscription-activity', async (req, res) => {
  const { action, before } = req.query;
  if (action !== undefined && action !== 'review' && action !== 'lidarr') {
    res.status(400).json({ error: 'Invalid action' });
    return;
  }
  if (before !== undefined && (typeof before !== 'string' || !/^[1-9]\d*$/.test(before) || Number(before) > 2147483647)) {
    res.status(400).json({ error: 'Invalid cursor' });
    return;
  }
  try {
    const limit = 20;
    const rows = await subscriptionActivity(req.user!.id, limit + 1, action, before ? Number(before) : undefined);
    const items = rows.slice(0, limit);
    res.json({ items, nextCursor: rows.length > limit ? items[limit - 1].id : null });
  } catch (error) {
    logger.error('Failed to fetch subscription activity', { error });
    res.status(500).json({ error: 'Failed to fetch subscription activity' });
  }
});

// Get dashboard stats
dashboardRouter.get('/stats', async (req, res) => {
  try {
    const userId = req.user!.id;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [
      activeSubscriptions,
      subscriptionRecordsMarkedAdded,
      pendingDiscoveryRecords,
      pendingReviews,
      recentRuns,
      activeConnections,
      recentAutoAdds,
    ] = await Promise.all([
      // Active subscriptions count
      prisma.subscription.count({
        where: { userId, isActive: true }
      }),
      
      // Result records marked added; these may repeat identities and include legacy evidence.
      prisma.subscriptionResult.count({
        where: {
          subscription: { userId },
          status: 'added',
          processedAt: { gte: thirtyDaysAgo }
        }
      }),

      // Match discovery's artist-only scope; album records are not reachable there.
      prisma.subscriptionResult.count({
        where: {
          subscription: { userId },
          itemType: 'artist',
          status: { in: ['pending', 'queued'] }
        }
      }),

      // Pending review items
      prisma.reviewItem.count({
        where: { userId, status: 'pending' }
      }),
      
      // Recent runs for job count
      prisma.subscriptionRun.count({
        where: {
          subscription: { userId },
          status: 'running'
        }
      }),

      // Active connections count
      prisma.connection.count({
        where: { userId, isActive: true }
      }),
      subscriptionActivity(userId, 5, 'lidarr'),
    ]);

    res.json({
      stats: {
        activeSubscriptions,
        subscriptionRecordsMarkedAdded,
        pendingDiscoveryRecords,
        pendingReviews,
        runningJobs: recentRuns,
        activeConnections,
        recentAutoAdds,
      }
    });
  } catch (error) {
    logger.error('Failed to fetch dashboard stats', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    res.status(500).json({ 
      error: 'Failed to fetch stats'
    });
  }
});

// Get recent activity
dashboardRouter.get('/activity', async (req, res) => {
  try {
    const userId = req.user!.id;
    const limit = parseInt(req.query.limit as string) || 10;

    // Get recent subscription runs
    const recentRuns = await prisma.subscriptionRun.findMany({
      where: { subscription: { userId } },
      orderBy: { startedAt: 'desc' },
      take: limit,
      include: {
        subscription: {
          select: { name: true, type: true }
        }
      }
    });

    const activities = recentRuns.map(run => ({
      id: run.id,
      type: 'subscription_run' as const,
      title: run.subscription.name,
      description: run.status === 'completed' 
        ? `Lidarr additions: ${run.lidarrAddedCount ?? 'unknown'} · Queued for review: ${run.queuedCount ?? 'unknown'} · Skipped: ${run.skippedCount}`
        : run.status === 'failed'
        ? `Failed: ${run.errorMessage}`
        : 'Running...',
      status: run.status,
      timestamp: run.completedAt || run.startedAt
    }));

    res.json({ activities });
  } catch (error) {
    logger.error('Failed to fetch activity', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    res.status(500).json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch activity' 
    });
  }
});

// Get connection status summary
dashboardRouter.get('/connections/summary', async (req, res) => {
  try {
    const userId = req.user!.id;

    const connections = await prisma.connection.findMany({
      where: { userId },
      select: {
        id: true,
        name: true,
        type: true,
        isActive: true,
        lastTest: true
      }
    });

    const summary = {
      total: connections.length,
      active: connections.filter(c => c.isActive).length,
      connections: connections.map(c => ({
        type: c.type,
        name: c.name,
        isActive: c.isActive,
        lastChecked: c.lastTest
      }))
    };

    res.json({ summary });
  } catch (error) {
    logger.error('Failed to fetch connection summary', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    res.status(500).json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch connection summary' 
    });
  }
});
