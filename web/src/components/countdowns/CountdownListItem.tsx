import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, countdownDays, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownListItem({ countdown, onEdit }: {
  countdown: Countdown;
  onEdit?: () => void;
}) {
  const days = countdownDays(countdown.daysAway);
  const content = (
    <>
      <CountdownEventImage countdown={countdown} variant="avatar" />
      <span className="countdown-list-details">
        <strong className="countdown-list-title">{countdown.title}</strong>
        <time dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate)}</time>
      </span>
      <span className="countdown-category">{countdownCategoryLabel(countdown.category)}</span>
      <span className="countdown-list-days">
        <strong className={days.small ? '' : 'countdown-list-today'}>{days.big}</strong>
        {days.small && <span>{days.small}</span>}
      </span>
    </>
  );
  if (onEdit) return <button type="button" className="countdown-list-item" onClick={onEdit} title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className="countdown-list-item" title={countdown.title}>{content}</article>;
}
