import { Link } from 'react-router-dom';
import { EmptyState } from '../components/ui/States';

export function NotFound() {
  return (
    <div className="p-[var(--page-gutter)]">
      <EmptyState page icon="compass" title="This page does not exist">
        <Link to="/" className="hz-button hz-button--primary mt-3">Go Home</Link>
      </EmptyState>
    </div>
  );
}
