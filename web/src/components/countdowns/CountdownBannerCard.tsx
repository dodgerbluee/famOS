import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownBannerCard({ countdown, onEdit }: {
  countdown: Countdown;
  onEdit?: () => void;
}) {
  const content = (
    <>
      <span className="countdown-banner-media">
        <CountdownEventImage countdown={countdown} variant="banner" />
        <span className="countdown-category">{countdownCategoryLabel(countdown.category)}</span>
      </span>
      <span className="countdown-banner-details">
        <strong className="countdown-banner-title">{countdown.title}</strong>
        <time className="countdown-banner-date" dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate)}</time>
        <span className="countdown-banner-days" aria-label={`${countdown.daysAway} ${countdown.daysAway === 1 ? 'day' : 'days'} to go`}>{countdown.daysAway}d</span>
      </span>
    </>
  );

  if (onEdit) return <button type="button" onClick={onEdit} className="countdown-banner-card" title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className="countdown-banner-card" title={countdown.title}>{content}</article>;
}
