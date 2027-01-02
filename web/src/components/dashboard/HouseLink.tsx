import { Link } from 'react-router-dom';
import { useServiceConnected } from '../../hooks/useServiceConnected';
import { useSmartAccess } from '../smart/useSmartAccess';

/** The house on Home. Tapping it goes in: the panels leave and the same picture stays. */
export function HouseLink({ className = '' }: { className?: string }) {
  const { allowed } = useSmartAccess(true);
  const connected = useServiceConnected();
  if (!allowed || !connected('smart')) return null;
  return (
    <Link to="/smart" className={`house-link ${className}`}>
      <span>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11 12 3l9 8v10H3zM10 21v-6h4v6" /></svg>
        Go inside
      </span>
    </Link>
  );
}
