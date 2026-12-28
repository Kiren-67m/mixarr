import Link from 'next/link';
import type { SubscriptionActivityItem } from '@/lib/hooks';

export function SubscriptionActivity({ items }: { items: SubscriptionActivityItem[] }) {
  return (
    <ul className="divide-y divide-border">
      {items.map(item => (
        <li key={item.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-xs">
          <span className="text-muted-foreground">
            {item.workerAction === 'lidarr' ? 'Auto-added to Lidarr' : 'Queued for review'}
          </span>
          <span className="min-w-0 flex-auto break-words">
            <span className="mr-2 text-muted-foreground">{item.itemType === 'album' ? 'Album' : 'Artist'}</span>
            <strong>{item.name}</strong>
            {item.artistName && !item.name.endsWith(` - ${item.artistName}`) && ` · ${item.artistName}`}
          </span>
          <Link className="break-words text-primary hover:underline"
            href={`/subscriptions/${item.subscriptionId}?tab=runs${item.runId ? `&run=${item.runId}` : ''}`}>
            {item.subscription.name}{item.runId && ` · Run ${item.runId}`}
          </Link>
          <time className="font-mono text-muted-foreground" dateTime={item.createdAt}>
            {new Date(item.createdAt).toLocaleString()}
          </time>
        </li>
      ))}
    </ul>
  );
}
