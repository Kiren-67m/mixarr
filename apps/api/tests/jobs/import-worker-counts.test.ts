import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/jobs/import-worker.js';

const mocks = vi.hoisted(() => ({
  process: vi.fn(), connection: vi.fn(), queue: vi.fn(), add: vi.fn(), progress: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => Promise<void>) {
      mocks.process.mockImplementation(processor);
    }
    on() {}
  },
}));
vi.mock('../../src/lib/redis.js', () => ({ createRedisConnection: vi.fn() }));
vi.mock('../../src/jobs/queue.js', () => ({ QUEUE_NAMES: { IMPORT: 'import' } }));
vi.mock('../../src/lib/db.js', () => ({ default: {
  importSource: { findUnique: async () => ({ type: 'saved_albums' }), update: vi.fn() },
  connection: { findFirst: mocks.connection },
} }));
vi.mock('../../src/types/connections.js', () => ({
  isSpotifyConfig: () => true, normalizeLidarrConfig: () => ({ qualityProfileId: 1, metadataProfileId: 1, rootFolderPath: '/music' }),
}));
vi.mock('../../src/services/spotify.js', () => ({
  SpotifyService: class {
    getAllSavedAlbums() {
      return ['First', 'Second'].map(name => ({ artists: [{ name }], name, release_date: '2026' }));
    }
  },
}));
vi.mock('../../src/services/lidarr.js', () => ({
  LidarrService: class { addArtistWithCacheWarm = mocks.add; },
  LidarrCache: class { refresh() {} exists() { return false; } },
}));
vi.mock('../../src/services/musicbrainz.js', () => ({
  MusicBrainzService: class { getMbidFromSpotifyArtist() { return 'artist-id'; } },
}));
vi.mock('../../src/utils/review-queue.js', () => ({ findOrCreateReviewItem: mocks.queue }));
vi.mock('../../src/routes/logs.js', () => ({ addLogEntry: vi.fn() }));

const run = (mode: string) => mocks.process({ data: { userId: 7, importSourceId: 9, mode }, updateProgress: mocks.progress });

describe('import job outcome counters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connection.mockResolvedValueOnce({ config: {} }).mockResolvedValue(null);
  });

  it.each(['queue', 'auto'])('separates duplicates in %s without Lidarr', async mode => {
    mocks.queue.mockResolvedValueOnce({ created: false }).mockResolvedValueOnce({ created: true });
    await run(mode);
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'complete', queued: 1, deduplicated: 1, lidarrAdded: 0,
    }));
  });

  it('keeps preview items separate from actual additions', async () => {
    await run('preview');
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ previewed: 2, queued: 0, lidarrAdded: 0 }));
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it('counts only new Lidarr additions', async () => {
    mocks.connection.mockResolvedValueOnce({ config: {} });
    mocks.add.mockResolvedValueOnce({ alreadyInLibrary: true }).mockResolvedValueOnce({});
    await run('auto');
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ lidarrAdded: 1, skipped: 1, queued: 0 }));
  });

  it('publishes partial counts when a queue write fails', async () => {
    mocks.queue.mockResolvedValueOnce({ created: true }).mockRejectedValueOnce(new Error('Write failed'));
    await expect(run('queue')).rejects.toThrow('Write failed');
    expect(mocks.progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed', queued: 1 }));
  });
});
