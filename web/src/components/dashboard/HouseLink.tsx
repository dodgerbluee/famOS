import { useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useServiceConnected } from '../../hooks/useServiceConnected';
import { useSmartAccess } from '../smart/useSmartAccess';

/**
 * The house on Home. Tapping it goes in: the panels leave and the same picture stays.
 * The picture is behind all of Home, so anywhere that it shows works, and the
 * link itself is for a keyboard or a screen reader.
 */
export function HouseLink({ label }: {
  /** Words to show. Without them the picture of the house itself is the link. */
  label?: string;
}) {
  const { allowed } = useSmartAccess(true);
  const connected = useServiceConnected();
  const shown = allowed && connected('smart');
  const navigate = useNavigate();
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const home = shown && !label ? link.current?.closest<HTMLElement>('.fixed-horizon-home') : null;
    if (!home) return;
    const tap = ({ target }: MouseEvent) => {
      if (!(target as Element).closest('a, button, input, select, [role], .home-panel, dialog')) navigate('/smart');
    };
    home.addEventListener('click', tap);
    return () => home.removeEventListener('click', tap);
  }, [shown, label, navigate]);
  useEffect(() => {
    if (!shown) return;
    // The page is ready by the time someone taps.
    const timer = window.setTimeout(() => void import('../../pages/Smart').catch(() => {}), 2_000);
    return () => window.clearTimeout(timer);
  }, [shown]);
  if (!shown) return null;
  return <Link ref={link} to="/smart" className={label ? 'house-link-words' : 'house-link'} aria-label={label ? undefined : 'Open the house'}>{label}</Link>;
}
