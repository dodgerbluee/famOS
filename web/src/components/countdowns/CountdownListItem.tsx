import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownListItem({ countdown, onEdit }: {
  countdown: Countdown;
  onEdit?: () => void;
}) {
  const content = (
    <>
      <CountdownEventImage countdown={countdown} variant="avatar" />
      <span className="countdown-list-details">
        <strong className="countdown-list-title">{countdown.title}</strong>
        <time dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate)}</time>
      </span>
      <span className="countdown-category">{countdownCategoryLabel(countdown.category)}</span>
      <span className="countdown-list-days">
        <strong>{countdown.daysAway}</strong>
        <span>{countdown.daysAway === 1 ? 'day' : 'days'} to go</span>
      </span>
    </>
  );
  if (onEdit) return <button type="button" className="countdown-list-item" onClick={onEdit} title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className="countdown-list-item" title={countdown.title}>{content}</article>;
}
