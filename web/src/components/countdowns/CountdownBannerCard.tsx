import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, countdownDays, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownBannerCard({ countdown, onOpen, nextLabel }: {
  countdown: Countdown;
  onOpen: () => void;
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
        <time className="countdown-banner-date" dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate, true)}</time>
        <span className="countdown-banner-days"><strong>{days.big}</strong>{days.small && <span>{days.small}</span>}</span>
      </span>
    </>
  );

  return <button type="button" onClick={onOpen} className={className} title={`${countdown.title}, ${formatCountdownDate(countdown.eventDate)}`}>{content}</button>;
}
