import { Link } from 'react-router-dom';
import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownListItem({ countdown, compact = false, to, onEdit }: {
  countdown: Countdown;
  compact?: boolean;
  to?: string;
  onEdit?: () => void;
}) {
  const className = `countdown-list-item${compact ? ' countdown-list-item--compact' : ''}`;
  const content = (
    <>
      <CountdownEventImage countdown={countdown} variant="avatar" />
      <span className="countdown-list-details">
        <strong className="countdown-list-title">{countdown.title}</strong>
        <time dateTime={countdown.eventDate}>{formatCountdownDate(countdown.eventDate, compact)}</time>
      </span>
      <span className="countdown-category">{countdownCategoryLabel(countdown.category)}</span>
      <span className="countdown-list-days">
        <strong>{countdown.daysAway}</strong>
        <span>{countdown.daysAway === 1 ? 'day' : 'days'} to go</span>
      </span>
    </>
  );
  if (to) return <Link to={to} className={className} title={countdown.title}>{content}</Link>;
  if (onEdit) return <button type="button" className={className} onClick={onEdit} title={`Edit ${countdown.title}`}>{content}</button>;
  return <article className={className} title={countdown.title}>{content}</article>;
}
