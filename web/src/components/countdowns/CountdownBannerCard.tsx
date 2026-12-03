import { Link } from 'react-router-dom';
import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownBannerCard({ countdown, compact = false, to, onEdit }: {
  countdown: Countdown;
  compact?: boolean;
  to?: string;
  onEdit?: () => void;
}) {
  const className = `countdown-banner-card${compact ? ' countdown-banner-card--compact' : ''}`;
  const content = (
    <>
      <span className="countdown-banner-media">
        <CountdownEventImage countdown={countdown} variant="banner" />
        <span className="countdown-category">{countdownCategoryLabel(countdown.category)}</span>
      </span>
      <span className="countdown-banner-details">
        <strong className="countdown-banner-title">{countdown.title}</strong>
        <time className="countdown-banner-date" dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate, compact)}</time>
        <span className="countdown-banner-days" aria-label={`${countdown.daysAway} ${countdown.daysAway === 1 ? 'day' : 'days'} to go`}>{countdown.daysAway}d</span>
      </span>
    </>
  );

  if (to) return <Link to={to} className={className} title={countdown.title}>{content}</Link>;
  if (onEdit) return <button type="button" onClick={onEdit} className={className} title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className={className} title={countdown.title}>{content}</article>;
}
