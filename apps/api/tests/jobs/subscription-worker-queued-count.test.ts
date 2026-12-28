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
  subscriptionRun: { create: async () => ({ id: 42 }), update: mocks.updateRun },
  subscription: { findUnique: mocks.findSubscription, update: mocks.updateSubscription },
  connection: { findMany: async () => [] },
  subscriptionResult: { create: mocks.recordResult },
} }));
vi.mock('../../src/jobs/strategies/registry.js', () => ({
  registerStrategy: vi.fn(),
  getStrategy: () => ({ execute: mocks.execute }),
}));
vi.mock('../../src/utils/review-queue.js', () => ({ findOrCreateReviewItem: mocks.queue }));
vi.mock('../../src/services/artist-images.js', () => ({ getArtistImages: async () => new Map() }));
vi.mock('../../src/routes/logs.js', () => ({ addLogEntry: vi.fn() }));
vi.mock('../../src/services/notifications.js', () => ({ notificationService: { send: vi.fn() } }));

const run = () => mocks.process({ data: { userId: 1, subscriptionId: 2 }, updateProgress: vi.fn() });

describe('subscription run queue counts', () => {
  beforeEach(() => {
    mocks.findSubscription.mockResolvedValue({ userId: 1, name: 'Weekly', resultHandling: 'queue' });
    mocks.execute.mockResolvedValue({
      artists: [{ name: 'First', mbid: 'one', source: 'test' }, { name: 'Second', mbid: 'two', source: 'test' }],
      albums: [{ albumName: 'Third', artistName: 'Another', source: 'test' }],
    });
    mocks.queue.mockResolvedValue({ created: true });
  });

  it('counts new artist and album review items and excludes duplicates', async () => {
    mocks.queue.mockResolvedValueOnce({ created: false });
    await run();
    expect(mocks.queue).toHaveBeenCalledTimes(3);
    expect(mocks.updateRun).toHaveBeenCalledWith({
      where: { id: 42 },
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

  it('retains the queue write when recording an album result fails', async () => {
    mocks.execute.mockResolvedValue({ artists: [], albums: [{ artistName: 'One', albumName: 'Two', source: 'test' }] });
    mocks.recordResult.mockRejectedValueOnce(new Error('Result write failed'));
    await expect(run()).rejects.toThrow('Result write failed');
    expect(mocks.updateRun.mock.calls[0][0].data).toMatchObject({ status: 'failed', queuedCount: 1 });
  });
});
