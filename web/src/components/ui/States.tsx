import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export function EmptyState({ icon, title, children, page = false }: {
  icon: IconName; title: string; children?: ReactNode;
  /** The whole page is empty, so this is its heading. */
  page?: boolean;
}) {
  const Heading = page ? 'h1' : 'h2';
  return (
    <div className="hz-empty">
      <Icon name={icon} className="mx-auto size-10 text-ink-muted" />
      <Heading>{title}</Heading>
      {children && <div>{children}</div>}
    </div>
  );
}

export function LoadError({ what, onRetry, shown = false }: {
  what: string; onRetry: () => void;
  /** Something loaded earlier is still on the page. */
  shown?: boolean;
}) {
  return (
    <div role="alert" className="hz-notice">
      <span>{shown ? `Could not refresh ${what}. This may be out of date.` : `Could not load ${what}.`}</span>
      <button type="button" className="hz-button" onClick={onRetry}>Try again</button>
    </div>
  );
}

export function LoadingRows({ label }: { label: string }) {
  return (
    <div role="status" className="grid gap-3 sm:grid-cols-2">
      <span className="sr-only">{label}</span>
      {[0, 1, 2, 3].map((row) => <div key={row} className="h-20 animate-pulse rounded-card bg-panel" />)}
    </div>
  );
}
