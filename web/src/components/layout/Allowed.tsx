import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { EmptyState } from '../ui/States';

/** Shows a page only to people who may use it. The server checks again. */
export function Allowed({ to, children }: { to: string; children: ReactNode }) {
  const { hasPermission } = useAuth();
  if (hasPermission(to)) return children;
  return (
    <div className="p-[var(--page-gutter)]">
      <EmptyState icon="lock" title="This page is not turned on for you">
        <p>Ask a grown-up who runs Horizon if you need it.</p>
        <Link to="/" className="hz-button mt-3">Go Home</Link>
      </EmptyState>
    </div>
  );
}
