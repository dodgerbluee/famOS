import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { ErrorBoundary } from '../ErrorBoundary';

const RETRY_MS = 60_000;

/** Keeps the menu usable when one page breaks. Nobody may be near a wall screen, so it also tries again by itself. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary key={pathname} fallback={(retry) => <PageError onRetry={retry} />}>{children}</ErrorBoundary>;
}

function PageError({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onRetry, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [onRetry]);
  return (
    <div role="alert" className="grid h-full min-h-[40vh] place-content-center gap-3 p-6 text-center">
      <h1 className="text-xl font-semibold text-ink">This page ran into a problem</h1>
      <p className="text-ink-muted">The rest of Horizon still works.</p>
      <button type="button" className="hz-button hz-button--primary mx-auto" onClick={onRetry}>Try again</button>
    </div>
  );
}
