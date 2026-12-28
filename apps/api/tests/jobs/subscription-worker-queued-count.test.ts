import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/jobs/subscription-worker.js';

const mocks = vi.hoisted(() => ({
  process: vi.fn(),
  execute: vi.fn(),
  findSubscription: vi.fn(),
  updateSubscription: vi.fn(),
  updateRun: vi.fn(),
  recordResult: vi.fn(),
  queue: vi.fn(),
  progress: vi.fn(),
  connections: vi.fn(),
  add: vi.fn(),
  send: vi.fn(),
}));

// Exercise the processor registered by the worker without connecting to Redis.
vi.mock('bullmq', () => ({
  Queue: class {},
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => Promise<void>) {
      mocks.process.mockImplementation(processor);
    }
    on() {}
  },
}));
vi.mock('../../src/lib/redis.js', () => ({ createRedisConnection: vi.fn() }));
vi.mock('../../src/jobs/queue.js', () => ({ QUEUE_NAMES: { SUBSCRIPTION: 'subscription' } }));
vi.mock('../../src/lib/db.js', () => ({ default: {
  $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
  subscriptionRun: { create: async () => ({ id: 42 }), update: mocks.updateRun },
  subscription: { findUnique: mocks.findSubscription, update: mocks.updateSubscription },
  connection: { findMany: mocks.connections },
  subscriptionResult: { create: mocks.recordResult },
} }));
vi.mock('../../src/jobs/strategies/registry.js', () => ({
  registerStrategy: vi.fn(),
  getStrategy: () => ({ execute: mocks.execute }),
}));
vi.mock('../../src/utils/review-queue.js', () => ({ findOrCreateReviewItem: mocks.queue }));
vi.mock('../../src/services/artist-images.js', () => ({ getArtistImages: async () => new Map() }));
vi.mock('../../src/routes/logs.js', () => ({ addLogEntry: vi.fn() }));
vi.mock('../../src/services/notifications.js', () => ({ notificationService: { send: mocks.send } }));

vi.mock('../../src/services/lidarr.js', () => ({
  LidarrCache: class { async refresh() {} async exists() { return false; } },
  LidarrService: class { addArtistWithCacheWarm = mocks.add; },
}));

const run = () => mocks.process({ data: { userId: 1, subscriptionId: 2 }, updateProgress: mocks.progress });

describe('subscription run queue counts', () => {
  beforeEach(() => {
    mocks.findSubscription.mockResolvedValue({ userId: 1, name: 'Weekly', resultHandling: 'queue' });
    mocks.execute.mockResolvedValue({
      artists: [{ name: 'First', mbid: 'one', source: 'test' }, { name: 'Second', mbid: 'two', source: 'test' }],
      albums: [{ albumName: 'Third', artistName: 'Another', source: 'test' }],
    });
    mocks.queue.mockResolvedValue({ created: true });
    mocks.connections.mockResolvedValue([]);
  });

  it('counts new artist and album review items and excludes duplicates', async () => {
    mocks.queue.mockResolvedValueOnce({ created: false });
    await run();
    expect(mocks.queue).toHaveBeenCalledTimes(3);
    expect(mocks.recordResult.mock.calls.map(([row]) => row.data.workerAction)).toEqual([undefined, 'review', 'review']);
    expect(mocks.updateSubscription.mock.calls[0][0].data.reviewQueuedTotal).toEqual({ increment: 2 });
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ runId: 42, queued: 2, lidarrAdded: 0 }));
    expect(mocks.updateRun).toHaveBeenCalledWith({
      where: { id: 42, status: 'running' },
      data: expect.objectContaining({ status: 'completed', resultsCount: 3, queuedCount: 2 }),
    });
  });

  it('records a known zero for previews while preserving the last run total', async () => {
    mocks.findSubscription.mockResolvedValue({ userId: 1, name: 'Weekly', resultHandling: 'preview' });
    await run();
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.updateRun.mock.calls[0][0].data.queuedCount).toBe(0);
    expect(mocks.updateSubscription.mock.calls[0][0].data.lastRunCount).toBe(3);
  });

  it.each(['auto', 'slskd_queue'])('counts fallback review items for %s without a connection', async resultHandling => {
    mocks.findSubscription.mockResolvedValue({ userId: 1, name: 'Weekly', resultHandling });
    await run();
    expect(mocks.updateRun.mock.calls[0][0].data.queuedCount).toBe(2);
  });

  it('counts only new Lidarr artists even if the cache missed an existing artist', async () => {
    mocks.findSubscription.mockResolvedValue({ userId: 1, name: 'Weekly', resultHandling: 'auto' });
    mocks.connections.mockResolvedValue([{ type: 'lidarr', userId: 1, config: {
      qualityProfileId: 1, metadataProfileId: 1, rootFolderPath: '/music',
    } }]);
    mocks.add.mockResolvedValueOnce({ alreadyInLibrary: true }).mockResolvedValueOnce({});
    await run();
    expect(mocks.recordResult.mock.calls[0][0].data).toMatchObject({ status: 'skipped' });
    expect(mocks.recordResult.mock.calls[1][0].data).toMatchObject({ workerAction: 'lidarr', processedAt: expect.any(Date) });
    expect(mocks.updateRun.mock.calls[0][0].data).toMatchObject({ lidarrAddedCount: 1, skippedCount: 1 });
    expect(mocks.updateSubscription.mock.calls[0][0].data.lidarrAddedTotal).toEqual({ increment: 1 });
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ lidarrAdded: 1, queued: 0 }));
  });

  it('does not increment totals twice on a late notification error', async () => {
    mocks.send.mockRejectedValueOnce(new Error('Notification failed'));
    await expect(run()).rejects.toThrow('Notification failed');
    expect(mocks.updateRun).toHaveBeenCalledTimes(1);
    expect(mocks.updateSubscription).toHaveBeenCalledTimes(1);
  });

  it('retains the queue write when recording an album result fails', async () => {
    mocks.execute.mockResolvedValue({ artists: [], albums: [{ artistName: 'One', albumName: 'Two', source: 'test' }] });
    mocks.recordResult.mockRejectedValueOnce(new Error('Result write failed'));
    await expect(run()).rejects.toThrow('Result write failed');
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed', queued: 1 }));
    expect(mocks.updateSubscription.mock.calls[0][0].data.reviewQueuedTotal).toEqual({ increment: 1 });
    expect(mocks.updateRun.mock.calls[0][0].data).toMatchObject({ status: 'failed', queuedCount: 1 });
  });
});
