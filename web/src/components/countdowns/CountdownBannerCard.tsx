import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, countdownDays, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownBannerCard({ countdown, onEdit, nextLabel }: {
  countdown: Countdown;
  onEdit?: () => void;
  nextLabel?: string;
}) {
  const className = `countdown-banner-card${nextLabel ? ' countdown-banner-card--featured' : ''}`;
  const days = countdownDays(countdown.daysAway);
  const content = (
    <>
      <span className="countdown-banner-media">
        <CountdownEventImage countdown={countdown} variant="banner" />
        <span className="countdown-category">{nextLabel ?? countdownCategoryLabel(countdown.category)}</span>
      </span>
      <span className="countdown-banner-details">
        <strong className="countdown-banner-title">{countdown.title}</strong>
        <time className="countdown-banner-date" dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate)}</time>
        <span className="countdown-banner-days"><strong>{days.big}</strong>{days.small && <span>{days.small}</span>}</span>
      </span>
    </>
  );

  if (onEdit) return <button type="button" onClick={onEdit} className={className} title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className={className} title={countdown.title}>{content}</article>;
}
