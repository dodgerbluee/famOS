import type { Countdown } from '../../api/client';
import { countdownCategoryLabel, countdownDays, formatCountdownDate } from '../../lib/countdowns';
import { CountdownEventImage } from './CountdownEventImage';

export function CountdownListItem({ countdown, onOpen }: {
  countdown: Countdown;
  onOpen: () => void;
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
  return <button type="button" className="countdown-list-item" onClick={onOpen} title={countdown.title}>{content}</button>;
}
