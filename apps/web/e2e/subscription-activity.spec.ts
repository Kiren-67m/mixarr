import { test, expect, expectCatalogFits } from './catalog-fixtures';

const createdAt = '2026-10-09T12:00:00Z';
const subscription = { name: 'Weekly discoveries' };
const artist = {
  id: 20, subscriptionId: 11, runId: 71, subscription, createdAt,
  itemType: 'artist', name: 'Auto Artist', artistName: null, workerAction: 'lidarr',
};
const album = {
  ...artist, id: 19, itemType: 'album', name: 'Review Album', artistName: 'Guest Artist', workerAction: 'review',
};

test('discovery links auto-adds to their source run and leaves legacy counts unknown', async ({ catalogPage: page }) => {
  await page.route('**/api/dashboard/stats', route => route.fulfill({ json: { stats: { recentAutoAdds: [artist] } } }));
  await page.goto('/');
  await expect(page.getByText('Auto Artist', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Weekly discoveries · Run 71' }).click();
  await expect(page).toHaveURL(/subscriptions\/11\?tab=runs&run=71/);
  await expect(page.getByText(/Lidarr additions: unknown · Queued for review: 3/)).toBeVisible();
});

test('subscription totals and exact per-run counts distinguish zero from unknown', async ({ catalogPage: page }) => {
  await page.route('**/api/subscriptions', route => route.fulfill({ json: { subscriptions: [{
    id: 11, userId: 7, ...subscription, type: 'lastfm_similar', config: {}, resultHandling: 'queue', isActive: true,
    schedule: '0 0 * * 0', countersSince: createdAt, lidarrAddedTotal: 12, reviewQueuedTotal: 4,
  }] } }));
  await page.route('**/api/subscriptions/11/runs', route => route.fulfill({ json: { runs: [{
    id: 71, status: 'completed', resultsCount: 2, addedCount: 2, lidarrAddedCount: 2, queuedCount: 0,
    skippedCount: 0, startedAt: createdAt, completedAt: createdAt,
  }] } }));
  await page.goto('/subscriptions');
  await expect(page.getByText('12 added to Lidarr')).toBeVisible();
  await expect(page.getByText('4 queued for review')).toBeVisible();
  await page.getByRole('link', { name: /Totals since/ }).click();
  await expect(page.getByText(/Lidarr additions: 2 · Queued for review: 0/)).toBeVisible();
});

test('history pages and filters the original actions on a narrow screen', async ({ catalogPage: page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.route('**/api/logs?**', route => route.fulfill({ json: { logs: [], total: 0, hasMore: false } }));
  await page.route('**/api/dashboard/subscription-activity*', route => {
    const params = new URL(route.request().url()).searchParams;
    const review = params.get('action') === 'review' || params.get('before') === '20';
    return route.fulfill({ json: { items: review ? [album] : [artist], nextCursor: review || params.has('action') ? null : 20 } });
  });
  await page.goto('/logs');
  await page.getByText(/Your subscription history/).click();
  await expect(page.getByText('Auto Artist')).toBeVisible();
  await page.getByRole('button', { name: 'Older actions' }).click();
  await expect(page.getByText('Review Album')).toBeVisible();
  await expect(page.getByText(/Guest Artist/)).toBeVisible();
  await expectCatalogFits(page);
  await page.getByRole('button', { name: 'Review queue', exact: true }).click();
  await expect(page.getByText('Auto Artist')).toHaveCount(0);
  await expect(page.getByText('Review Album')).toBeVisible();
  await page.getByRole('button', { name: 'Lidarr auto-adds' }).click();
  await expect(page.getByText('Auto Artist')).toBeVisible();
  await expect(page.getByText('Review Album')).toHaveCount(0);
});

test('jobs expose completed and partial counts without guessing legacy totals', async ({ catalogPage: page }) => {
  const data = { subscriptionId: 11, subscriptionName: subscription.name };
  const progress = { phase: 'completed', runId: 71, lidarrAdded: 2, queued: 0, skipped: 1 };
  await page.route('**/api/jobs/recent/**', route => route.fulfill({ json: {
    jobs: route.request().url().includes('/recent/import') ? [
      { id: '4', state: 'completed', data: { importSourceName: 'Test import' }, progress: { ...progress, phase: 'complete', deduplicated: 3 } },
    ] : [
      { id: '1', state: 'completed', data, progress },
      { id: '2', state: 'failed', data, progress: { ...progress, phase: 'failed', runId: 72, lidarrAdded: 0, queued: 4 } },
      { id: '3', state: 'completed', data, progress: 100 },
    ],
  } }));
  await page.goto('/jobs');
  await expect(page.getByText('2 added to Lidarr')).toBeVisible();
  await expect(page.getByText('0 queued for review')).toBeVisible();
  await expect(page.getByText('4 queued for review')).toBeVisible();
  await expect(page.getByText('Run counts unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Import Jobs' }).click();
  await expect(page.getByText('3 duplicates')).toBeVisible();
});
